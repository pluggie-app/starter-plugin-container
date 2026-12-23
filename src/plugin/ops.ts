import { z } from "zod";
import type { TenantContext } from "./context.js";
import { WireError } from "./errors.js";
import {
  approveInputSchema,
  listInputSchema,
  PLUGIN_ID,
  submitInputSchema,
  type Review,
} from "./model.js";
import type { ReviewStore } from "./store.js";

/** What an operation runs with: the verified context and the plugin's own parts. */
export interface Call {
  ctx: TenantContext;
  store: ReviewStore;
  moderation: boolean;
  now: Date;
}

export type Effect = "read" | "change" | "destructive";

export interface Operation {
  name: string;
  method: "GET" | "POST";
  summary: string;
  effect: Effect;
  input: z.ZodType;
  /** HTTP status of a success. */
  status: 200 | 201;
  run(input: unknown, call: Call): Promise<unknown>;
}

const pascal = (snake: string): string =>
  snake
    .split("_")
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join("");

/**
 * The action Pluggie checks for an op, and stamps in the context's `actions`: `plugin-<id>:<Op>`.
 * An admin page's context carries none, so framing a page never lets a caller run an op.
 */
export const actionOf = (op: string): string =>
  `plugin-${PLUGIN_ID.replaceAll("_", "-")}:${pascal(op)}`;

function define<I extends z.ZodType>(
  op: Omit<Operation, "input" | "run"> & {
    input: I;
    handler(input: z.infer<I>, call: Call): Promise<unknown>;
  },
): Operation {
  const { handler, ...rest } = op;
  return { ...rest, run: (raw, call) => handler(op.input.parse(raw), call) };
}

export const OPERATIONS: readonly Operation[] = [
  define({
    name: "submit",
    method: "POST",
    summary:
      "Submit a review; it is published at once, or waits for approval when moderation is on",
    effect: "change",
    status: 201,
    input: submitInputSchema,
    async handler(input, { ctx, store, moderation, now }) {
      const at = now.toISOString();
      const review: Review = {
        id: crypto.randomUUID(),
        ...input,
        author: ctx.subject ?? ctx.caller.id,
        status: moderation ? "pending" : "approved",
        createdAt: at,
        approvedAt: moderation ? null : at,
      };
      await store.insert(ctx.environmentId, review);
      return review;
    },
  }),
  define({
    name: "approve",
    method: "POST",
    summary: "Publish a pending review",
    effect: "change",
    status: 200,
    input: approveInputSchema,
    async handler(input, { ctx, store, now }) {
      const review = await store.approve(ctx.environmentId, input.id, now.toISOString());
      if (!review)
        throw new WireError("E_NOT_FOUND", `no review ${input.id} in this environment`, 404);
      return review;
    },
  }),
  define({
    name: "list",
    method: "GET",
    summary: "List reviews, newest first, optionally of one status or subject",
    effect: "read",
    status: 200,
    input: listInputSchema,
    async handler(input, { ctx, store }) {
      return { reviews: await store.list(ctx.environmentId, input) };
    },
  }),
];

export const operationNamed = (name: string): Operation | undefined =>
  OPERATIONS.find((op) => op.name === name);
