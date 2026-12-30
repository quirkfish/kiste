// Getting started from the command line, inside the image (`docker compose exec`): how to open a new Kiste, and a token
// for an agent (ADR 0038). It works on the database next to the running server and needs no sign-in: whoever may run
// commands in the container owns the data anyway.
//
//   docker compose exec kiste node src/setup.ts --url http://192.168.1.5:3000
//   docker compose exec -T kiste node src/setup.ts token Claude Code
import { parseArgs } from "node:util";
import { configureAuditRetention, connectAgent, openDb, setupCode } from "@kiste/core/db";
import { systemContext } from "./audit.ts";
import { loadConfig, normalizePublicUrl } from "./config.ts";

const USAGE = `Usage: node src/setup.ts [--url <address>]
       node src/setup.ts token <agent name>

Without a command: shows how to set up this Kiste. With --url (the address you open Kiste at) it prints a link that
contains the setup code.

token: creates the agent if there is none of that name yet, and prints a new access token for it and nothing else, so
that another command can take it in through $(…) without showing it.`;

/** Until the server answers, the database may still be missing or migrating. */
async function waitForServer(port: number) {
  for (let attempt = 0; attempt < 30; attempt++) {
    const res = await fetch(`http://127.0.0.1:${port}/api/v1/health`).catch(() => undefined);
    if (res?.ok) return;
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  throw new Error(
    "Kiste does not answer. Is it running? `docker compose logs kiste` shows why not.",
  );
}

function instructions(code: string | undefined, address: string | undefined): string {
  const url = address ?? "http://<address of this computer>:3000";
  if (!code) return `Kiste is already set up. Sign in at ${url}`;
  return address
    ? `Kiste is running. Open this link to create your account; it works until the first account exists:\n\n  ${url}/setup#${code}\n`
    : `Kiste is running. Create your account in the browser:\n\n  Open        ${url}/setup\n  Setup code  ${code}\n`;
}

try {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { url: { type: "string" }, help: { type: "boolean", short: "h" } },
  });
  // The name may come as several words: quotes easily get lost on the way through ssh or PowerShell.
  const [command, ...words] = positionals;
  const name = words.join(" ");
  if (values.help) {
    console.log(USAGE);
    process.exit(0);
  }
  if (command !== undefined && (command !== "token" || !name)) {
    throw new Error(USAGE);
  }
  const config = loadConfig();
  await waitForServer(config.port);
  const db = openDb(config.dataDir, { migrate: false });
  configureAuditRetention(config.auditRetention);
  if (name) {
    console.log(connectAgent(db, name, systemContext()));
  } else {
    const address = values.url ? normalizePublicUrl(values.url) : config.publicUrl;
    console.log(instructions(setupCode(db), address));
  }
  db.$client.close();
} catch (err) {
  console.error((err as Error).message);
  process.exit(1);
}
