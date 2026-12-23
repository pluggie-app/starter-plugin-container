import { z } from "zod";
import { OPERATIONS } from "./ops.js";
import { PLUGIN_ID } from "./model.js";

/** The plugin's per-environment settings, as the admin form would show them. */
const settingsSchema = z.object({
  moderation: z
    .boolean()
    .default(true)
    .describe("New reviews wait for a moderator's approval before they are published"),
});

const jsonSchema = (schema: z.ZodType): Record<string, unknown> => {
  const { $schema: _dialect, ...rest } = z.toJSONSchema(schema, {
    io: "input",
    unrepresentable: "any",
  });
  return rest;
};

/** The admin page's slug: framed from `<endpoint>/admin/<slug>?ctx=...`. */
export const MODERATION_SLUG = "moderation";

/** The plugin manifest v1 served at `/.well-known/pluggie-plugin`; ops come from the operation table. */
export function pluginManifest() {
  return {
    id: PLUGIN_ID,
    version: "0.1.0",
    name: "Reviews",
    description: "Customers submit reviews; moderators approve them before they are published.",
    runtime: {
      apiVersion: "v1" as const,
      services: [{ id: "content" }, { id: "notify", optional: true }],
      // Declared so the owner approves them at enable; a plugin callback credential (BACKLOG EXT-2) will use them.
      grants: ["notify:Send"],
      settings: jsonSchema(settingsSchema),
      ops: OPERATIONS.map((op) => ({
        name: op.name,
        method: op.method,
        path: `/ops/${op.name}`,
        summary: op.summary,
        effect: op.effect,
        input: jsonSchema(op.input),
      })),
      admin: {
        nav: [{ label: "Reviews", icon: "star", page: "moderation" }],
        pages: [{ id: "moderation", slug: MODERATION_SLUG, title: "Moderation", icon: "star" }],
      },
      events: [{ type: "content.entry.created" }],
    },
  };
}
export type PluginManifest = ReturnType<typeof pluginManifest>;
