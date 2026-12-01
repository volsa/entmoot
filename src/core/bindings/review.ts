/**
 * The review that every forge binding posts: a body and the comments attached to lines of changed files.
 */

export type Review = {
    body: string;
    comments: ReviewComment[];
};

export type ReviewComment = {
    path: string;
    line: number; // in the new version of the file
    body: string;
};
