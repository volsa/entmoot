/**
 * Resolves repository paths, review commits, change statistics, and local or pull request metadata. Pull
 * requests come from a GitHub or Gitea Actions event payload, or from the environment of a Jenkins
 * multibranch build.
 */

import { readFileSync } from "node:fs";

import { type Changes, summarizeChanges } from "./diff.js";
import { runGit } from "./git.js";

export type Context = {
    root: string;
    headSha: string;
    mergeBaseSha: string;
    changes: Changes;
    origin: LocalOrigin | PullRequestOrigin;
};

export type LocalOrigin = {
    kind: "local";
    baseRef: string;
    headRef: string;
    untracked: number;
};

export type PullRequestOrigin = {
    kind: "pull-request";
    host: Host;
    api: string; // base URL of the forge's REST API
    repo: string;
    number: number;
    baseRef: string;
    headRef: string;
};

export type Host = "github" | "gitea";

type Commits = Pick<Context, "headSha" | "mergeBaseSha" | "origin">;

export function resolveContext(base?: string): Context {
    const root = runGit(process.cwd(), "rev-parse", "--show-toplevel");

    const commits = resolveCommits(root, base);
    const changes = summarizeChanges(root, commits);

    return { root, ...commits, changes };
}

function resolveCommits(root: string, base?: string): Commits {
    // Pick the pull request source of the CI system, or a local comparison outside of CI
    const eventPath = process.env.GITHUB_EVENT_PATH;
    if (eventPath) {
        return resolveActionsPullRequest(root, eventPath);
    }

    if (process.env.CHANGE_ID) {
        return resolveJenkinsPullRequest(root);
    }

    return resolveLocal(root, base);
}

function resolveLocal(root: string, base?: string): Commits {
    // Resolve branch names
    const baseRef = base ?? defaultBranch(root);
    const headRef = runGit(root, "rev-parse", "--abbrev-ref", "HEAD");

    const baseSha = runGit(root, "rev-parse", baseRef);
    const headSha = runGit(root, "rev-parse", "HEAD");
    const mergeBaseSha = runGit(root, "merge-base", baseSha, headSha);

    const status = runGit(root, "status", "--porcelain").split("\n");
    const untracked = status.filter((line) => line.startsWith("??")).length;

    return {
        headSha,
        mergeBaseSha,
        origin: { kind: "local", baseRef, headRef, untracked },
    };
}

function resolveActionsPullRequest(root: string, eventPath: string): Commits {
    const event = JSON.parse(readFileSync(eventPath, "utf8"));
    const pullRequest = event.pull_request;

    // Validate the pull request and its source repository
    if (!pullRequest) {
        throw new Error("found no pull request in the event payload");
    }

    if (pullRequest.head?.repo?.full_name !== requireEnv("GITHUB_REPOSITORY")) {
        throw new Error("refusing to review a pull request from another repository");
    }

    const baseRef = pullRequest.base.ref;
    const headSha = pullRequest.head.sha; // the event's frozen head, not the synthetic merge checkout

    return {
        headSha,
        mergeBaseSha: mergeBase(root, baseRef, headSha),
        origin: {
            kind: "pull-request",
            host: process.env.GITEA_ACTIONS ? "gitea" : "github",
            api: requireEnv("GITHUB_API_URL"),
            repo: pullRequest.base.repo.full_name,
            number: pullRequest.number,
            baseRef,
            headRef: pullRequest.head.ref,
        },
    };
}

function resolveJenkinsPullRequest(root: string): Commits {
    // Validate the pull request's source repository
    if (process.env.CHANGE_FORK) {
        throw new Error("refusing to review a pull request from another repository");
    }

    // Read the forge and the repository from the pull request's address, `<server>/<owner>/<repo>/pulls/<n>`
    const url = requireEnv("CHANGE_URL");
    const { server, repo, number } =
        /^(?<server>.+)\/(?<repo>[^/]+\/[^/]+)\/pulls\/(?<number>\d+)\/?$/.exec(url)?.groups ?? {};

    if (server === undefined || repo === undefined || number === undefined) {
        throw new Error(`found no Gitea pull request at CHANGE_URL ${url}; Jenkins runs support Gitea only`);
    }

    const baseRef = requireEnv("CHANGE_TARGET");
    const headSha = runGit(root, "rev-parse", "HEAD"); // the job checks out the pull request head, not a merge

    return {
        headSha,
        mergeBaseSha: mergeBase(root, baseRef, headSha),
        origin: {
            kind: "pull-request",
            host: "gitea",
            api: `${server}/api/v1`,
            repo,
            number: Number(number),
            baseRef,
            headRef: requireEnv("CHANGE_BRANCH"),
        },
    };
}

function mergeBase(root: string, baseRef: string, headSha: string): string {
    let baseSha: string;
    try {
        baseSha = runGit(root, "rev-parse", "--verify", "--quiet", `origin/${baseRef}`);
    } catch {
        throw new Error(`failed to find the base branch origin/${baseRef}; fetch it before the review`);
    }

    try {
        return runGit(root, "merge-base", baseSha, headSha);
    } catch {
        throw new Error(`failed to find the merge base with origin/${baseRef}; fetch the full history`);
    }
}

function defaultBranch(root: string): string {
    try {
        return runGit(root, "rev-parse", "--abbrev-ref", "origin/HEAD");
    } catch {
        throw new Error("failed to detect the default branch; try `git remote set-head origin --auto`");
    }
}

function requireEnv(name: string): string {
    const value = process.env[name];
    if (!value) {
        throw new Error(`missing ${name} in the environment`);
    }

    return value;
}
