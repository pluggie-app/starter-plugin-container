export type HttpStatus = 400 | 401 | 403 | 404 | 405 | 409 | 500 | 503;

/**
 * An error a caller can branch on: `code` is a stable E_* string, the message is for people,
 * `status` is the HTTP status the plugin answers with.
 */
export class WireError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status: HttpStatus = 500,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = "WireError";
  }
}

export const errorMessage = (e: unknown): string => (e instanceof Error ? e.message : String(e));
