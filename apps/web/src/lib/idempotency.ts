// One `Idempotency-Key` per operation (ADR 0011): retrying the same operation (an error, a lost response) sends the same
// key, so nothing is created twice. If the content changes (another name, another target), it is a different operation:
// the server would reject the same key with different content with 422.
import { newIdempotencyKey } from "@quirkfish/kiste-api";

/** Holds the key of the operation currently running or that failed last. */
export function createKeyring(make: () => string = newIdempotencyKey) {
  let last: { content: string; key: string } | undefined;
  return {
    /** The key for this content: the same as in the last attempt if the content stayed the same, otherwise a new one. */
    keyFor(content: unknown): string {
      const text = JSON.stringify(content);
      if (last?.content !== text) last = { content: text, key: make() };
      return last.key;
    },
    /** The operation succeeded: the next one with the same content is a new one. */
    done() {
      last = undefined;
    },
  };
}
