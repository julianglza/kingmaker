/** An error whose message is written for the person using the app, and so is safe to show them. */
export class ShownError extends Error {}

/**
 * What an API answers when something fails: a message meant for people as is, anything else (a
 * database or provider error, which can name internals) replaced by `fallback` and logged instead.
 */
export function publicMessage(err: unknown, fallback: string): string {
  if (err instanceof ShownError) return err.message;
  console.error(err);
  return fallback;
}
