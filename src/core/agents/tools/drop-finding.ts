/**
 * Defines the Pi tool with which the coordinator drops findings by their number.
 */

import { defineTool, type ToolDefinition } from "@earendil-works/pi-coding-agent";
import { type Static, Type } from "typebox";

const DROP_SCHEMA = Type.Object({
    finding: Type.Integer({ description: "Number of the finding to drop" }),
    reason: Type.Union([Type.Literal("duplicate"), Type.Literal("sensitive")]),
});

export type Drop = Static<typeof DROP_SCHEMA>;

export function createDropFindingTool(drops: Drop[], count: number): ToolDefinition<typeof DROP_SCHEMA> {
    return defineTool({
        name: "drop_finding",
        label: "Drop finding",
        description: "Drop one finding so that it is not posted.",
        parameters: DROP_SCHEMA,
        execute: async (_toolCallId, drop) => {
            if (drop.finding < 1 || drop.finding > count) {
                throw new Error(`There is no finding ${drop.finding}, they are numbered 1 to ${count}.`);
            }

            drops.push(drop);
            return { content: [{ type: "text", text: `dropped finding ${drop.finding}` }], details: {} };
        },
    });
}
