/**
 * Reads the discussion already on a pull request, its reviews and comment threads, and posts review results
 * as a review through GitHub's API, attaching each comment to a line in the new version of its file.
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

export type Discussion = {
    reviews: Remark[]; // the bodies of earlier reviews
    threads: Thread[];
};

export type Thread = {
    file: string;
    line: number | null; // in the new version of the file, null once the thread is outdated
    originalLine: number;
    outdated: boolean;
    resolved: boolean;
    comments: { nodes: Remark[] };
};

export type Remark = {
    author: { login: string } | null; // null for a deleted account
    text: string;
};

type DiscussionPage = {
    reviews: { nodes: Remark[] };
    threads: { nodes: Thread[]; pageInfo: { hasNextPage: boolean; endCursor: string } };
};

const DISCUSSION_QUERY = `
    query ($owner: String!, $name: String!, $number: Int!, $cursor: String) {
        repository(owner: $owner, name: $name) {
            pullRequest(number: $number) {
                reviews(last: 100) { nodes { author { login } text: body } }
                threads: reviewThreads(first: 100, after: $cursor) {
                    pageInfo { hasNextPage endCursor }
                    nodes {
                        file: path line originalLine outdated: isOutdated resolved: isResolved
                        comments(first: 100) { nodes { author { login } text: body } }
                    }
                }
            }
        }
    }`;

export async function fetchDiscussion(origin: PullRequestOrigin, token: string): Promise<Discussion> {
    const [owner, name] = origin.repo.split("/");
    const discussion: Discussion = { reviews: [], threads: [] };

    for (let cursor: string | undefined; ; ) {
        const variables = { owner, name, number: origin.number, cursor };
        const response = await fetch(process.env.GITHUB_GRAPHQL_URL ?? "https://api.github.com/graphql", {
            method: "POST",
            headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
            body: JSON.stringify({ query: DISCUSSION_QUERY, variables }),
        });

        const result = (await response.json()) as {
            data?: { repository?: { pullRequest?: DiscussionPage } };
        };
        const page = result.data?.repository?.pullRequest;
        if (!page) {
            const reason = JSON.stringify(result);
            throw new Error(`failed to read the pull request's discussion (${response.status}): ${reason}`);
        }

        // Every page repeats the reviews and brings the next threads
        discussion.reviews = page.reviews.nodes;
        discussion.threads.push(...page.threads.nodes);

        if (!page.threads.pageInfo.hasNextPage) {
            return discussion;
        }
        cursor = page.threads.pageInfo.endCursor;
    }
}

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
