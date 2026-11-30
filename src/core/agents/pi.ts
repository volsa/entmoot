/**
 * Runs review skills and the coordinator in separate Pi sessions and collects findings and failures.
 */

import { tmpdir } from "node:os";
import { join } from "node:path";

import { type AssistantMessage, clampThinkingLevel, InMemoryCredentialStore } from "@earendil-works/pi-ai";
import {
    type AgentSession,
    createAgentSession,
    DefaultResourceLoader,
    ModelRuntime,
    SessionManager,
    SettingsManager,
    type ToolDefinition,
} from "@earendil-works/pi-coding-agent";

import type { Discussion } from "../bindings/github.js";
import type { Context } from "../context.js";
import type { Credentials } from "../credentials.js";
import { commentableRanges } from "../diff.js";
import type { Skill } from "../skills.js";
import { getModels, type Mode, type ModelChoice } from "./model.js";
import {
    buildCoordinatorSystemPrompt,
    buildCoordinatorUserPrompt,
    buildSystemPrompt,
    buildUserPrompt,
} from "./prompt.js";
import { createDropFindingTool, type Drop } from "./tools/drop-finding.js";
import { createReportFindingTool, type Finding } from "./tools/report-finding.js";

export type AgentResult = {
    skill: Skill;
    findings: Finding[];
    cost: number;
    error?: string;
    note?: string;
};

export type AgentStats = {
    cost: number;
    findings: number;
};

export type Outcome = {
    results: AgentResult[]; // without the findings the coordinator dropped
    coordinatorCost: number;
    coordinatorNote?: string; // what the coordinator dropped, or why it could not
};

export type AgentRunner = {
    run(
        skill: Skill,
        context: Context,
        diff: string,
        onProgress: (stats: AgentStats) => void,
    ): Promise<AgentResult>;
    coordinate(results: AgentResult[], discussion: Discussion, root: string): Promise<Outcome>;
};

const READ_ONLY_TOOLS = ["read", "grep", "find", "ls"];
// TODO: make the budget configurable, track it across all agents rather than per agent, and apply it to pull
// request runs only, since local runs will sit on a subscription rather than pay per token
const BUDGET_USD = 5;

export async function prepare(credentials: Credentials): Promise<AgentRunner> {
    // Configure Pi with in-memory credentials
    const modelRuntime = await ModelRuntime.create({
        credentials: new InMemoryCredentialStore(),
        modelsPath: null,
    });
    await modelRuntime.setRuntimeApiKey(credentials.provider, credentials.apiKey);

    // Validate configured models before starting agents
    const choices = getModels(credentials.provider);
    const errors: string[] = [];

    for (const mode of Object.keys(choices) as Mode[]) {
        const choice = choices[mode];
        const model = modelRuntime.getModel(choice.provider, choice.model);

        if (model === undefined) {
            errors.push(`${mode}: unknown model ${choice.provider}/${choice.model}`);
            continue;
        }

        if (clampThinkingLevel(model, choice.effort) !== choice.effort) {
            errors.push(`${mode}: ${choice.model} does not support effort ${choice.effort}`);
        }
    }

    if (errors.length > 0) {
        throw new Error(errors.join("\n"));
    }

    return {
        run: (skill, context, diff, onProgress) =>
            runAgent(modelRuntime, choices[skill.entmoot.mode], skill, context, diff, onProgress),
        coordinate: (results, discussion, root) =>
            coordinate(modelRuntime, choices.deep, root, results, discussion),
    };
}

async function runAgent(
    modelRuntime: ModelRuntime,
    choice: ModelChoice,
    skill: Skill,
    context: Context,
    diff: string,
    onProgress: (stats: AgentStats) => void,
): Promise<AgentResult> {
    // Create the agent's findings collection and reporting tool
    const findings: Finding[] = [];
    const reportFinding = createReportFindingTool(findings, commentableRanges(diff));

    try {
        const systemPrompt = buildSystemPrompt(skill, READ_ONLY_TOOLS, reportFinding.name);
        const session = await openSession(
            modelRuntime,
            choice,
            context.root,
            systemPrompt,
            READ_ONLY_TOOLS,
            reportFinding,
        );

        // Report the running cost and finding count after every model turn and tool call, stopping past the budget
        let overBudget = false;
        const report = (): void => {
            onProgress({ cost: spent(session), findings: findings.length });

            if (!overBudget && spent(session) > BUDGET_USD) {
                overBudget = true;
                void session.abort();
            }
        };
        const unsubscribe = session.subscribe((event) => {
            if (event.type === "turn_end" || event.type === "tool_execution_end") {
                report();
            }
        });
        report();

        try {
            await session.prompt(buildUserPrompt(diff));

            // Collect the final agent status
            const error = failure(session, overBudget);
            const note = overBudget ? `ran out of budget at $${BUDGET_USD}, findings are partial` : undefined;

            return { skill, findings, cost: spent(session), error, note };
        } finally {
            unsubscribe();
            session.dispose();
        }
    } catch (cause) {
        const error = cause instanceof Error ? cause.message : String(cause);
        return { skill, findings, cost: 0, error }; // failed before the session produced any usage
    }
}

async function coordinate(
    modelRuntime: ModelRuntime,
    choice: ModelChoice,
    root: string,
    results: AgentResult[],
    discussion: Discussion,
): Promise<Outcome> {
    // Number the findings of all skills, the coordinator dropping them by number
    const reported = results.flatMap((result) =>
        result.findings.map((finding) => ({ skill: result.skill.name, finding })),
    );
    if (reported.length === 0) {
        return { results, coordinatorCost: 0 };
    }

    const numbered = reported.map(({ skill, finding }, index) => ({ number: index + 1, skill, ...finding }));
    const drops: Drop[] = [];
    const dropFinding = createDropFindingTool(drops, reported.length);

    try {
        const systemPrompt = buildCoordinatorSystemPrompt(dropFinding.name);
        const session = await openSession(modelRuntime, choice, root, systemPrompt, [], dropFinding);

        try {
            await session.prompt(buildCoordinatorUserPrompt(numbered, discussion));

            const error = failure(session);
            if (error !== undefined) {
                throw new Error(error);
            }

            // Take the dropped findings out of their skills' results
            const dropped = drops.map((drop) => reported[drop.finding - 1]?.finding);
            const kept = results.map((result) => ({
                ...result,
                findings: result.findings.filter((finding) => !dropped.includes(finding)),
            }));
            const reasons = drops.map((drop) => drop.reason).join(", ");
            const coordinatorNote =
                drops.length === 0 ? undefined : `dropped ${drops.length} findings: ${reasons}`;

            return { results: kept, coordinatorCost: spent(session), coordinatorNote };
        } finally {
            session.dispose();
        }
    } catch (cause) {
        const error = cause instanceof Error ? cause.message : String(cause);
        return { results, coordinatorCost: 0, coordinatorNote: `failed, findings are unfiltered: ${error}` };
    }
}

async function openSession(
    modelRuntime: ModelRuntime,
    choice: ModelChoice,
    root: string,
    systemPrompt: string,
    tools: string[],
    customTool: ToolDefinition,
): Promise<AgentSession> {
    const model = modelRuntime.getModel(choice.provider, choice.model);
    if (model === undefined) {
        throw new Error(`unreachable: missing model ${choice.provider}/${choice.model}`);
    }

    // Configure the prompt without automatic resource discovery
    const resourceLoader = new DefaultResourceLoader({
        cwd: root,
        agentDir: join(tmpdir(), "entmoot-pi"), // avoids the user's ~/.pi/agent directory
        settingsManager: SettingsManager.inMemory(),
        noExtensions: true,
        noSkills: true,
        noPromptTemplates: true,
        noThemes: true,
        noContextFiles: true,
        systemPromptOverride: () => systemPrompt,
        appendSystemPromptOverride: () => [],
    });
    await resourceLoader.reload();

    const { session } = await createAgentSession({
        cwd: root,
        model,
        thinkingLevel: choice.effort,
        modelRuntime,
        tools: [...tools, customTool.name],
        customTools: [customTool],
        resourceLoader,
        sessionManager: SessionManager.inMemory(root),
        settingsManager: SettingsManager.inMemory({ compaction: { enabled: false } }),
    });

    return session;
}

function spent(session: AgentSession): number {
    return session.messages.reduce(
        (sum, message) => (message.role === "assistant" ? sum + message.usage.cost.total : sum),
        0,
    );
}

function failure(session: AgentSession, abortExpected = false): string | undefined {
    const last = session.messages.findLast(
        (message): message is AssistantMessage => message.role === "assistant",
    ); // includes provider errors
    const failed = last?.stopReason === "error" || (last?.stopReason === "aborted" && !abortExpected);

    return failed ? (last.errorMessage ?? `model stopped with ${last.stopReason}`) : undefined;
}
