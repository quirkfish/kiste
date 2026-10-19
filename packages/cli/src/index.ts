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

// `exitCode` statt `process.exit`: Ausgaben an eine Pipe gehen sonst evtl. verloren.
process.exitCode = await run(process.argv.slice(2), {
  env: process.env,
  stdin: process.stdin,
  stdout: process.stdout,
  stderr: process.stderr,
  fetch: (input, init) => globalThis.fetch(input, init),
  platform: process.platform,
  homedir: safeHomedir(),
});
