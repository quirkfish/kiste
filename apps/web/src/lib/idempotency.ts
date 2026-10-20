// Ein `Idempotency-Key` je Vorgang (ADR 0011): Wer denselben Vorgang noch einmal versucht (ein Fehler, die Antwort ging
// verloren), schickt denselben Schlüssel, dann entsteht nichts doppelt. Ändert sich der Inhalt (ein anderer Name, ein anderes
// Ziel), ist es ein anderer Vorgang: Derselbe Schlüssel mit anderem Inhalt wiese der Server mit 422 ab.
import { newIdempotencyKey } from "@kiste/api";

/** Hält den Schlüssel des Vorgangs, der gerade läuft oder zuletzt scheiterte. */
export function createKeyring(make: () => string = newIdempotencyKey) {
  let last: { content: string; key: string } | undefined;
  return {
    /** Der Schlüssel für diesen Inhalt: derselbe wie beim letzten Versuch, wenn der Inhalt gleich blieb, sonst ein neuer. */
    keyFor(content: unknown): string {
      const text = JSON.stringify(content);
      if (last?.content !== text) last = { content: text, key: make() };
      return last.key;
    },
    /** Der Vorgang ist gelungen: Ein nächster mit demselben Inhalt ist ein neuer. */
    done() {
      last = undefined;
    },
  };
}
