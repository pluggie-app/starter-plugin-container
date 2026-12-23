import type { ListQuery, Review } from "./model.js";

/**
 * Where reviews live. Every method takes the environment first and every implementation scopes
 * every row and query by it: one deployment can serve several environments.
 */
export interface ReviewStore {
  insert(environmentId: string, review: Review): Promise<void>;
  /** Publishes a review (idempotent: an approved one keeps its first `approvedAt`); undefined when there is none. */
  approve(environmentId: string, id: string, at: string): Promise<Review | undefined>;
  list(environmentId: string, query: ListQuery): Promise<Review[]>;
  /** Records an event id; false when it was already recorded, so a redelivery is skipped. */
  recordEvent(environmentId: string, event: { id: string; type: string }): Promise<boolean>;
  /** Throws when the store cannot be reached. */
  ping(): Promise<void>;
}

/** An in-memory store: the reference for the contract, used by tests and a first run. */
export class MemoryReviewStore implements ReviewStore {
  private readonly reviews = new Map<string, Review>();
  private readonly events = new Set<string>();

  insert(environmentId: string, review: Review): Promise<void> {
    this.reviews.set(`${environmentId}/${review.id}`, review);
    return Promise.resolve();
  }

  approve(environmentId: string, id: string, at: string): Promise<Review | undefined> {
    const key = `${environmentId}/${id}`;
    const found = this.reviews.get(key);
    if (!found) return Promise.resolve(undefined);
    const approved: Review = {
      ...found,
      status: "approved",
      approvedAt: found.approvedAt ?? at,
    };
    this.reviews.set(key, approved);
    return Promise.resolve(approved);
  }

  list(environmentId: string, query: ListQuery): Promise<Review[]> {
    const rows = [...this.reviews.entries()]
      .filter(([key]) => key.startsWith(`${environmentId}/`))
      .map(([, review]) => review)
      .filter((r) => query.status === undefined || r.status === query.status)
      .filter((r) => query.subject === undefined || r.subject === query.subject)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    return Promise.resolve(rows.slice(0, query.limit));
  }

  recordEvent(environmentId: string, event: { id: string }): Promise<boolean> {
    const key = `${environmentId}/${event.id}`;
    if (this.events.has(key)) return Promise.resolve(false);
    this.events.add(key);
    return Promise.resolve(true);
  }

  ping(): Promise<void> {
    return Promise.resolve();
  }
}
