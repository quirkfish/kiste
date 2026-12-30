import { type ChildProcess, execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { type AddressInfo, createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { type BrowserContext, test as base, expect, type Page } from "@playwright/test";

export { expect } from "@playwright/test";

/** Fixed admin token of the test servers (setup requires it). */
export const ADMIN_TOKEN = "e2e-admin-token-0123456789";

const SERVER_ENTRY = fileURLToPath(new URL("../../server/src/index.ts", import.meta.url));
const SETUP_ENTRY = fileURLToPath(new URL("../../server/src/setup.ts", import.meta.url));
/** How long a server may take to start. */
const START_TIMEOUT_MS = 20_000;
/** How often `startServer` tries a new port when someone else took the chosen one. */
const PORT_ATTEMPTS = 5;
/** From this level on (pino: 40 = warn), the server's log lines appear in the test output. */
const SHOWN_LOG_LEVEL = 40;

const exited = (child: ChildProcess) => child.exitCode !== null || child.signalCode !== null;

/**
 * A port the system currently hands out as free. Fixed ports collided as soon as two runs ran at the same time
 * (`EADDRINUSE`, or worse: a test talked to the other run's server). Until the server binds the port, another process
 * can take it; then the start fails and `startServer` picks a new one.
 */
async function freePort(): Promise<number> {
  const probe = createServer().listen(0);
  await once(probe, "listening");
  const { port } = probe.address() as AddressInfo;
  probe.close();
  await once(probe, "close");
  return port;
}

/** Another process took the port before the server could bind it. */
class PortTaken extends Error {}

/**
 * Starts a server on `port`. It is ready as soon as it reports itself that it is listening: its start line in the log
 * with this port and this data directory. An answer on `/health` alone would not prove that, because on a port the
 * server did not get, another Kiste server (say, that of a parallel run) might answer.
 */
async function launch(port: number, host: string, configured: boolean) {
  const url = `http://${host}:${port}`;
  const dataDir = mkdtempSync(join(tmpdir(), "kiste-e2e-"));
  const child = spawn(process.execPath, [SERVER_ENTRY], {
    env: {
      ...process.env,
      KISTE_PORT: String(port),
      KISTE_DATA_DIR: dataDir,
      ...(configured && { KISTE_PUBLIC_URL: url, KISTE_ADMIN_TOKEN: ADMIN_TOKEN }),
      // `info` for the start line; only `warn` and above are passed through.
      KISTE_LOG_LEVEL: "info",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });

  // Collected until the start to detect `EADDRINUSE`; everything is printed.
  let startErrors: string | undefined = "";
  child.stderr.on("data", (chunk: Buffer) => {
    if (startErrors !== undefined) startErrors += chunk.toString();
    process.stderr.write(chunk);
  });
  const listening = new Promise<void>((ready) => {
    createInterface({ input: child.stdout }).on("line", (line) => {
      let record: { level?: number; port?: number; dataDir?: string } | undefined;
      try {
        record = JSON.parse(line);
      } catch {
        record = undefined;
      }
      if (record?.port === port && record.dataDir === resolve(dataDir)) ready();
      else if (!record || (record.level ?? 0) >= SHOWN_LOG_LEVEL) process.stdout.write(`${line}\n`);
    });
  });

  async function stop() {
    if (!exited(child)) {
      const done = once(child, "exit");
      child.kill("SIGTERM");
      const forced = setTimeout(() => child.kill("SIGKILL"), 5000);
      await done;
      clearTimeout(forced);
    }
    rmSync(dataDir, { recursive: true, force: true });
  }

  // Every outcome returns its error as a value instead of rejecting: whatever happens after the start (the server ends
  // with `stop`) would otherwise be left as an unhandled rejection. `close` rather than `exit`: only then is stderr read.
  const ended = once(child, "close").then(([code]) =>
    startErrors?.includes("EADDRINUSE")
      ? new PortTaken(`Port ${port} is in use`)
      : new Error(`Kiste server exited (code ${code})`),
  );
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<Error>((settle) => {
    timer = setTimeout(
      () => settle(new Error("Kiste server did not become ready in time")),
      START_TIMEOUT_MS,
    );
  });
  const failure = await Promise.race([listening.then(() => undefined), ended, late]);
  clearTimeout(timer);
  startErrors = undefined;
  if (failure) {
    await stop();
    throw failure;
  }
  return { url, dataDir, stop };
}

/** Runs `node src/setup.ts` for a test server, like `docker compose exec kiste` does, and returns what it prints. */
export async function setupCommand(server: { url: string; dataDir: string }, ...args: string[]) {
  const { stdout } = await promisify(execFile)(process.execPath, [SETUP_ENTRY, ...args], {
    env: {
      ...process.env,
      KISTE_PORT: new URL(server.url).port,
      KISTE_DATA_DIR: server.dataDir,
    },
  });
  return stdout.trim();
}

/** Starts a server with an empty data directory on a free port; `stop` ends it and cleans up. */
async function startServer(host: string, configured: boolean) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await launch(await freePort(), host, configured);
    } catch (err) {
      if (!(err instanceof PortTaken) || attempt >= PORT_ATTEMPTS) throw err;
    }
  }
}

/** Name of the function through which every page reports a CSP violation to the test. */
const CSP_REPORT = "__kisteReportCspViolation";

/**
 * The CSP guard of a context: collected violations and the check that there were none. `assertNone` first flushes: a
 * report the page has sent but the test has not received yet (the binding call is in flight) still counts. Call it
 * before closing the context.
 */
export type CspGuard = { violations: string[]; assertNone: () => Promise<void> };

/**
 * Attaches the CSP guard to `context` (ADR 0007, N-4): every violation on one of its pages (`securitypolicyviolation`
 * or a console error about the CSP, also from workers) ends up in `violations`. Call it before the first `newPage`,
 * otherwise pages that are already open lack the init script.
 */
export async function guardCsp(context: BrowserContext): Promise<CspGuard> {
  const violations: string[] = [];
  // The page reports to the test right away: anything kept in the page would be lost with the next
  // navigation or when it closes.
  await context.exposeFunction(CSP_REPORT, (message: string) => {
    violations.push(message);
  });
  await context.addInitScript((report) => {
    document.addEventListener("securitypolicyviolation", (event) => {
      const send = (window as unknown as Record<string, unknown>)[report];
      const what = `${event.violatedDirective} blocked ${event.blockedURI || "inline"}`;
      if (typeof send === "function") send(`${what} on ${event.documentURI}`);
    });
  }, CSP_REPORT);
  context.on("console", (message) => {
    if (message.type() === "error" && /Content Security Policy/i.test(message.text())) {
      violations.push(`console: ${message.text()}`);
    }
  });
  return {
    violations,
    assertNone: async () => {
      // One round trip per open page: the page reports in the order the events happen, and the answer to this call
      // only arrives after the reports sent before it. A closed or crashed page has nothing left to report.
      for (const page of context.pages()) {
        await page.evaluate(() => new Promise((done) => setTimeout(done, 0))).catch(() => {});
      }
      expect(violations, "Content Security Policy violations").toEqual([]);
    },
  };
}

/**
 * Address of the test server per context, for the `Origin` header of mutating requests (`apiAs` in `data-team.ts`). An
 * `APIRequestContext` does not reveal its `baseURL`; `context` and the contexts from `openAs`/`visitor` are registered.
 */
const origins = new WeakMap<BrowserContext, string>();

/** Origin of the test server `context` runs against; only for contexts from this file's fixtures. */
export function originOf(context: BrowserContext): string {
  const origin = origins.get(context);
  if (!origin) throw new Error("Context does not come from `context`, `openAs` or `visitor`");
  return origin;
}

/** Credentials for `openAs`. */
export type Credentials = { handle: string; password: string };

/**
 * For `test.use(PLAIN_HTTP)` at the top of a spec: Kiste is opened as `http://kiste.test:<port>`, the way it runs in a
 * home network, and out of the box: neither its address nor an admin token is configured (ADR 0038). Unlike `localhost`
 * that is no secure context, so browser features such as `navigator.clipboard` are missing.
 */
export const PLAIN_HTTP = {
  host: "kiste.test",
  configured: false,
  launchOptions: { args: ["--host-resolver-rules=MAP kiste.test 127.0.0.1"] },
};

/**
 * `test` with a Kiste server of its own per test: fresh database, fixed admin token, free port.
 * That way flows do not depend on each other and run in parallel, even two runs at the same time; `page`
 * opens its URLs relative to this server.
 *
 * Every test also checks the app's Content Security Policy (ADR 0007, N-4, `guardCsp`): a
 * violation on any page makes it fail without the specs having to know about it,
 * also in the additional contexts from `openAs` and `visitor`. A test that deliberately wants to
 * trigger a block uses `guardCsp` on a context it opens itself.
 *
 * Additional contexts (a second human, an anonymous visitor) run against the same server: `openAs(user)`
 * opens a fresh context and signs `user` in through the API, `visitor` is the page of an
 * anonymous context. Both get `baseURL` and `locale` explicitly (the specs' English texts
 * depend on `locale`); on teardown their guards check (after a flush) and then they are closed.
 */
export const test = base.extend<{
  /** Host name in the server's address; anything but `localhost` needs `PLAIN_HTTP` for the browser to find it. */
  host: string;
  /** Whether the server knows its address (`KISTE_PUBLIC_URL`) and has the fixed admin token. */
  configured: boolean;
  server: { url: string; dataDir: string };
  baseURL: string;
  cspGuard: undefined;
  openAs: (user: Credentials) => Promise<Page>;
  visitor: Page;
}>({
  host: ["localhost", { option: true }],
  configured: [true, { option: true }],

  server: async ({ host, configured }, use) => {
    const server = await startServer(host, configured);
    try {
      await use(server);
    } finally {
      await server.stop();
    }
  },
  baseURL: async ({ server }, use) => use(server.url),

  cspGuard: [
    async ({ context, baseURL }, use) => {
      origins.set(context, new URL(baseURL).origin);
      const guard = await guardCsp(context);
      await use(undefined);
      await guard.assertNone();
    },
    { auto: true },
  ],

  openAs: async ({ browser, baseURL, locale }, use) => {
    const opened: { context: BrowserContext; guard: CspGuard }[] = [];
    await use(async (user) => {
      const context = await browser.newContext({ baseURL, locale });
      origins.set(context, new URL(baseURL).origin);
      const guard = await guardCsp(context);
      opened.push({ context, guard });
      // Fresh context without a cookie: the login passes the CSRF protection without `Origin` (see `apiAs`).
      const res = await context.request.post("/api/v1/auth/login", { data: user });
      expect(res.status(), `sign-in of ${user.handle}`).toBe(200);
      return context.newPage();
    });
    // Every guard is checked, and every context closed, even if one of them found a violation.
    const checks = await Promise.allSettled(opened.map(({ guard }) => guard.assertNone()));
    for (const { context } of opened) await context.close();
    for (const check of checks) if (check.status === "rejected") throw check.reason;
  },

  visitor: async ({ browser, baseURL, locale }, use) => {
    const context = await browser.newContext({ baseURL, locale });
    origins.set(context, new URL(baseURL).origin);
    const guard = await guardCsp(context);
    await use(await context.newPage());
    try {
      await guard.assertNone();
    } finally {
      await context.close();
    }
  },
});
