/**
 * Coordinates branch review and reports progress and findings, posting them to the pull request when run
 * from one.
 */

import { type Outcome, prepare } from "../core/agents/pi.js";
import { fetchDiscussion, postReview } from "../core/bindings/github.js";
import { resolveContext } from "../core/context.js";
import { loadCredentials, verifyCredentials } from "../core/credentials.js";
import { resolveDiff } from "../core/diff.js";
import { getSkills } from "../core/skills.js";
import { createReporter } from "./reporter.js";

export async function runReview(): Promise<void> {
    const started = Date.now();
    const context = resolveContext();
    const credentials = loadCredentials(context.origin.kind === "pull-request");

    const reporter = createReporter(context, credentials.provider);
    reporter.printCredentials();

    // Stop when there is nothing to review
    reporter.printChanges();
    if (context.changes.files === 0) {
        return;
    }

    await verifyCredentials(credentials);

    // Prepare everything that can fail before the progress rows start animating
    const runner = await prepare(credentials);
    const diff = resolveDiff(context.root, context);

    const { skills, skillRoot, diagnostics } = getSkills(context.root);
    const progress = reporter.printSkills(skills, skillRoot, diagnostics);

    // Run review skills, settling each one's progress as it finishes
    const results = await Promise.all(
        skills.map(async (skill) => {
            const result = await runner.run(skill, context, diff, (stats) => progress.update(skill, stats));
            progress.settle(skill, result.error === undefined);
            return result;
        }),
    );

    // Let the coordinator drop duplicate and sensitive findings before any of them is printed or posted
    let outcome: Outcome = { results, coordinatorCost: 0 };
    if (context.origin.kind === "pull-request" && credentials.github !== undefined) {
        const discussion = await fetchDiscussion(context.origin, credentials.github);
        outcome = await runner.coordinate(results, discussion, context.root);
    }

    const elapsed = Date.now() - started;
    reporter.printFindings(outcome, elapsed);

    // Publish to the pull request, loadCredentials having guaranteed the token
    if (context.origin.kind === "pull-request" && credentials.github !== undefined) {
        const review = reporter.formatReview(outcome, elapsed);
        await postReview(context.origin, credentials.github, context.headSha, review);
    }

    // Fail the run when a skill never completed its review
    if (results.some((result) => result.error !== undefined)) {
        process.exitCode = 1;
    }
}
