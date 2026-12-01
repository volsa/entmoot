/**
 * Posts review results as a pull request review through GitHub's REST API, attaching each comment to a line
 * in the new version of its file.
 */

import type { PullRequestOrigin } from "../context.js";
import type { Review } from "./review.js";

export async function postReview(
    origin: PullRequestOrigin,
    token: string,
    headSha: string,
    review: Review,
): Promise<void> {
    const comments = review.comments.map((comment) => ({ ...comment, side: "RIGHT" }));

    const response = await fetch(`${origin.api}/repos/${origin.repo}/pulls/${origin.number}/reviews`, {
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
