/**
 * Produces the review patch and its change statistics from one shared revision range, so that both always
 * describe the same changes. Local runs compare the working tree with the merge base to include uncommitted
 * work, while pull requests compare the event's frozen head. Also reads from the patch which lines can take
 * an inline comment.
 */

import type { Context } from "./context.js";
import { runGit } from "./git.js";

export type Changes = {
    files: number;
    added: number;
    removed: number;
};

export type Target = Pick<Context, "mergeBaseSha" | "headSha" | "origin">;

export type Ranges = Map<string, [start: number, end: number][]>; // inclusive new-version lines by file path

export function resolveDiff(root: string, target: Target): string {
    return runGit(
        root,
        "-c",
        "core.quotePath=false",
        "diff",
        "--no-color",
        "--no-ext-diff",
        "--no-textconv",
        "--find-renames",
        "--unified=3",
        "--src-prefix=a/",
        "--dst-prefix=b/",
        ...revisions(target),
    );
}

export function commentableRanges(diff: string): Ranges {
    const ranges: Ranges = new Map();

    // A forge accepts inline comments only on the lines a hunk shows, so collect those of each file
    for (const section of diff.split(/^diff --git /m)) {
        const path = /^\+\+\+ b\/(.*?)\t?$/m.exec(section)?.[1]; // absent for a deleted file
        const hunks = section.matchAll(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/gm);

        if (path !== undefined) {
            const shown = Array.from(hunks, ([, start, count = "1"]): [number, number] => [
                Number(start),
                Number(start) + Number(count) - 1,
            ]);
            ranges.set(
                path,
                shown.filter(([start, end]) => start <= end), // a hunk that only removes lines shows none
            );
        }
    }

    return ranges;
}

export function summarizeChanges(root: string, target: Target): Changes {
    const output = runGit(root, "diff", "--numstat", "--find-renames", ...revisions(target));
    const changes = { files: 0, added: 0, removed: 0 };

    for (const line of output.split("\n").filter(Boolean)) {
        const [added, removed] = line.split("\t");
        changes.files++;
        changes.added += Number(added) || 0; // binary files report "-"
        changes.removed += Number(removed) || 0;
    }

    return changes;
}

function revisions({ mergeBaseSha, headSha, origin }: Target): string[] {
    return origin.kind === "local" ? [mergeBaseSha] : [mergeBaseSha, headSha];
}
