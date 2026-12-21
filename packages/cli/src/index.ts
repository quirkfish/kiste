// Entry point of the bundle (`dist/kiste.mjs`) and of `pnpm --filter @quirkfish/kiste start`; the logic is in `run.ts`.
import { homedir } from "node:os";
import { run } from "./run.ts";

/** The user's home; `os.homedir()` throws if neither `HOME` is set nor the UID has an entry (distroless). */
function safeHomedir(): string | undefined {
  try {
    return homedir();
  } catch {
    return undefined;
  }
}

let interrupt: AbortController | undefined;

/**
 * Ctrl+C and SIGTERM cancel running requests (`cancelled`) instead of ending the process in the middle of an upload.
 * The handler is installed only on first access: a command that cannot cancel anything (`login` waits on stdin) should
 * keep answering Ctrl+C as usual. `once`: the second signal ends the process in case cancelling hangs.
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

// `exitCode` instead of `process.exit`: output to a pipe might otherwise be lost.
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
