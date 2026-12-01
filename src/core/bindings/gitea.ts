/**
 * Posts review results as a pull request review through Gitea's REST API, attaching each comment to a line
 * in the new version of its file. Gitea creates the comments of a review one by one and keeps them in a
 * pending review until all succeed, so a failed post discards that pending review; the account's next review
 * would take its comments over otherwise.
 */

import type { PullRequestOrigin } from "../context.js";
import type { Review } from "./review.js";

type ListedReview = {
    id: number;
    state: string;
};

export async function postReview(
    origin: PullRequestOrigin,
    token: string,
    headSha: string,
    review: Review,
): Promise<void> {
    const reviews = `${origin.api}/repos/${origin.repo}/pulls/${origin.number}/reviews`;
    const headers = {
        authorization: `token ${token}`,
        accept: "application/json",
        "content-type": "application/json",
    };

    const comments = review.comments.map(({ path, line, body }) => ({ path, body, new_position: line }));
    const response = await fetch(reviews, {
        method: "POST",
        headers,
        body: JSON.stringify({ commit_id: headSha, event: "COMMENT", body: review.body, comments }),
    });

    if (!response.ok) {
        const reason = await response.text();
        const failure = `failed to post the review (${response.status} ${response.statusText}): ${reason}`;

        try {
            await discardPendingReview(reviews, headers);
        } catch (error) {
            throw new Error(`${failure}\n${error instanceof Error ? error.message : String(error)}`);
        }
        throw new Error(failure);
    }
}

async function discardPendingReview(reviews: string, headers: Record<string, string>): Promise<void> {
    // Gitea lists a pending review only to the account that created it, unless that account is a site admin
    for (let page = 1; ; page++) {
        const response = await fetch(`${reviews}?page=${page}`, { headers });
        if (!response.ok) {
            throw new Error(`failed to list the reviews (${response.status} ${response.statusText})`);
        }

        const listed = (await response.json()) as ListedReview[];
        if (listed.length === 0) {
            return;
        }

        const pending = listed.find((candidate) => candidate.state === "PENDING");
        if (pending !== undefined) {
            const deleted = await fetch(`${reviews}/${pending.id}`, { method: "DELETE", headers });
            if (!deleted.ok) {
                throw new Error(`failed to discard pending review ${pending.id} (${deleted.status})`);
            }
            return;
        }
    }
}
