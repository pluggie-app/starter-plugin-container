import { z } from "zod";

/** The plugin's id in Pluggie: the install key, and the end of its audience and action names. */
export const PLUGIN_ID = "reviews";

export const REVIEW_STATUSES = ["pending", "approved"] as const;

export const reviewSchema = z.object({
  id: z.uuid(),
  subject: z.string().min(1).max(200),
  rating: z.int().min(1).max(5),
  body: z.string().min(1).max(4000),
  author: z.string().min(1),
  status: z.enum(REVIEW_STATUSES),
  createdAt: z.string(),
  approvedAt: z.string().nullable(),
});
export type Review = z.infer<typeof reviewSchema>;

export const submitInputSchema = z.object({
  subject: z.string().min(1).max(200).describe("What is reviewed, e.g. a product id"),
  rating: z.int().min(1).max(5),
  body: z.string().min(1).max(4000),
});

export const approveInputSchema = z.object({ id: z.uuid().describe("The review to publish") });

export const listInputSchema = z.object({
  status: z.enum(REVIEW_STATUSES).optional(),
  subject: z.string().min(1).max(200).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});
export type ListQuery = z.infer<typeof listInputSchema>;

/** The event Pluggie Webhooks delivers: the same envelope for every type. */
export const eventEnvelopeSchema = z.object({
  id: z.string().min(1),
  type: z.string().min(1),
  occurredAt: z.string(),
  environmentId: z.uuid(),
  data: z.unknown(),
});
export type EventEnvelope = z.infer<typeof eventEnvelopeSchema>;
