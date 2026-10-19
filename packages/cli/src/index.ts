// Einstieg des Bundles (`dist/kiste.mjs`) und von `pnpm --filter @kiste/cli start`; die Logik steht in `run.ts`.
import { homedir } from "node:os";
import { run } from "./run.ts";

/** Home des Benutzers; `os.homedir()` wirft, wenn weder `HOME` gesetzt ist noch die UID einen Eintrag hat (distroless). */
function safeHomedir(): string | undefined {
  try {
    return homedir();
  } catch {
    return undefined;
  }
}

let interrupt: AbortController | undefined;

/**
 * Strg+C und SIGTERM brechen laufende Anfragen ab (`cancelled`), statt den Prozess mitten im Upload zu beenden. Die
 * Behandlung hängt erst am ersten Zugriff: Ein Befehl, der nichts abbrechen kann (`login` wartet auf stdin), soll
 * Strg+C weiter wie gewohnt beantworten. `once`: Das zweite Signal beendet den Prozess, falls das Abbrechen hängt.
 */
function interruptSignal(): AbortSignal {
  if (!interrupt) {
    const controller = new AbortController();
    interrupt = controller;
    for (const name of ["SIGINT", "SIGTERM"] as const) {
      process.once(name, () => controller.abort());
    }
  }
  return interrupt.signal;
}

// `exitCode` statt `process.exit`: Ausgaben an eine Pipe gehen sonst evtl. verloren.
process.exitCode = await run(process.argv.slice(2), {
  env: process.env,
  stdin: process.stdin,
  stdout: process.stdout,
  stderr: process.stderr,
  fetch: (input, init) => globalThis.fetch(input, init),
  platform: process.platform,
  homedir: safeHomedir(),
  get signal() {
    return interruptSignal();
  },
});
