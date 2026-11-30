/**
 * Defines the finding schema and a Pi tool that records findings in an agent's collection. A finding whose
 * line cannot take an inline comment is rejected, telling the agent which lines can.
 */

import { defineTool, type ToolDefinition } from "@earendil-works/pi-coding-agent";
import { type Static, Type } from "typebox";

import type { Ranges } from "../../diff.js";

export const NO_LINE = -1;

const FINDING_SCHEMA = Type.Object({
    file: Type.String({ description: "Path relative to the repository root, as in the diff" }),
    line: Type.Integer({
        description: `Line in the new version of the file that the diff shows, or ${NO_LINE} for no location`,
    }),
    column: Type.Optional(Type.Integer()),
    severity: Type.Union([Type.Literal("P0"), Type.Literal("P1"), Type.Literal("P2"), Type.Literal("P3")]),
    message: Type.String({
        description: "Concise, at most three sentences: the defect and its effect, nothing else",
    }),
});

export type Finding = Static<typeof FINDING_SCHEMA>;

const REPORT_FINDING_DESCRIPTION = [
    "Record one finding of your review, once per distinct problem.",
    "Severity: P0 must be fixed before merging, P1 should be fixed before merging, P2 should be fixed soon,",
    "P3 is a minor remark.",
].join(" ");

export function createReportFindingTool(
    findings: Finding[],
    ranges: Ranges,
): ToolDefinition<typeof FINDING_SCHEMA> {
    return defineTool({
        name: "report_finding",
        label: "Report finding",
        description: REPORT_FINDING_DESCRIPTION,
        parameters: FINDING_SCHEMA,
        execute: async (_toolCallId, { file: reported, line, ...rest }) => {
            const file = reported.replace(/^\.\//, "");
            const commentable = ranges.get(file) ?? [];
            const placed = commentable.some(([start, end]) => line >= start && line <= end);

            if (line !== NO_LINE && !placed) {
                const list = commentable.map(([start, end]) => `${start}-${end}`).join(", ");
                throw new Error(
                    [
                        `Line ${line} of ${file} cannot take an inline comment.`,
                        `Commentable ranges in this file: ${list || "none, the diff shows no lines of it"}.`,
                        "Report the finding on the most relevant commentable line,",
                        `or with line ${NO_LINE} to post it without a location.`,
                    ].join(" "),
                );
            }

            findings.push({ file, line, ...rest });
            return { content: [{ type: "text", text: `recorded finding #${findings.length}` }], details: {} };
        },
    });
}
