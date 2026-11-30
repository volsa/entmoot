/**
 * Posts review results as a pull request review through GitHub's REST API, attaching each comment to a line
 * in the new version of its file.
 */

import type { PullRequestOrigin } from "../context.js";

export type Review = {
    body: string;
    comments: ReviewComment[];
};

export type ReviewComment = {
    path: string;
    line: number; // in the new version of the file
    body: string;
};

export async function postReview(
    origin: PullRequestOrigin,
    token: string,
    headSha: string,
    review: Review,
): Promise<void> {
    const comments = review.comments.map((comment) => ({ ...comment, side: "RIGHT" }));

    const api = process.env.GITHUB_API_URL ?? "https://api.github.com";
    const response = await fetch(`${api}/repos/${origin.repo}/pulls/${origin.number}/reviews`, {
        method: "POST",
        headers: {
            authorization: `Bearer ${token}`,
            accept: "application/vnd.github+json",
            "content-type": "application/json",
        },
        body: JSON.stringify({ commit_id: headSha, event: "COMMENT", body: review.body, comments }),
    });

    if (!response.ok) {
        const reason = await response.text();
        throw new Error(`failed to post the review (${response.status} ${response.statusText}): ${reason}`);
    }
}
