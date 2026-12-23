import type { Review } from "./model.js";

const ESCAPES: Readonly<Record<string, string>> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

/** Review text is user input: every value that reaches the page goes through this. */
export const escapeHtml = (value: string): string =>
  value.replace(/[&<>"']/g, (c) => ESCAPES[c] ?? c);

const stars = (rating: number): string => "★".repeat(rating) + "☆".repeat(5 - rating);

function section(title: string, reviews: readonly Review[], empty: string): string {
  const rows = reviews
    .map(
      (r) => `<tr>
<td>${escapeHtml(r.subject)}</td>
<td aria-label="${r.rating} of 5">${stars(r.rating)}</td>
<td>${escapeHtml(r.body)}</td>
<td>${escapeHtml(r.author)}</td>
<td><time datetime="${escapeHtml(r.createdAt)}">${escapeHtml(r.createdAt.slice(0, 16).replace("T", " "))}</time></td>
<td><code>${escapeHtml(r.id)}</code></td>
</tr>`,
    )
    .join("\n");
  const table =
    reviews.length === 0
      ? `<p class="empty">${escapeHtml(empty)}</p>`
      : `<table><thead><tr><th>Subject</th><th>Rating</th><th>Review</th><th>Author</th><th>Submitted</th><th>Id</th></tr></thead><tbody>${rows}</tbody></table>`;
  return `<section><h2>${escapeHtml(title)} <span class="count">${reviews.length}</span></h2>${table}</section>`;
}

const STYLE = `body{font:14px/1.5 system-ui,sans-serif;margin:16px;color:#1b1b1f}
h1{font-size:18px}h2{font-size:15px;margin:24px 0 8px}.count{color:#6b6b76;font-weight:400}
table{border-collapse:collapse;width:100%}th,td{text-align:left;padding:6px 10px;border-bottom:1px solid #e3e3e8;vertical-align:top}
th{font-size:12px;color:#6b6b76;font-weight:600}code{font-size:12px}.empty,.hint{color:#6b6b76}`;

const page = (title: string, body: string): string =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(title)}</title><style>${STYLE}</style></head><body>${body}</body></html>`;

/** The moderation page: read only, so framing it can never run an op the caller has no grant for. */
export function moderationPage(pending: readonly Review[], approved: readonly Review[]): string {
  return page(
    "Reviews moderation",
    `<h1>Reviews</h1>
<p class="hint">Approve a review with the <code>approve</code> operation: <code>POST /api/v1/_plugin/reviews/approve</code> with <code>{"id": "..."}</code>.</p>
${section("Waiting for approval", pending, "Nothing is waiting.")}
${section("Latest published", approved, "Nothing is published yet.")}`,
  );
}

/** What an opened page says when its context is missing, expired or not for this plugin. */
export const expiredPage = (): string =>
  page(
    "Reviews",
    `<h1>Reviews</h1><p class="hint">This page opens from the Pluggie admin and lasts a minute. Open it again from there.</p>`,
  );
