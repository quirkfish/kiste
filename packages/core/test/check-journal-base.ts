// CI step "journal against the base" (job `check`, pull requests only): the entries of the base's `_journal.json` must be
// an unchanged prefix of the entries in the checkout (`prefixProblems`). The base is fetched through the REST API because
// the checkout has `persist-credentials: false` and a `git fetch` fails in a private repository.
// Usage: `GH_TOKEN=… REPO=owner/name BASE_SHA=… node packages/core/test/check-journal-base.ts`.
// If the base cannot be read, the script fails (Node exits with 1 on an uncaught exception).
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { type JournalEntry, prefixProblems } from "./journal.ts";

const { GH_TOKEN, REPO, BASE_SHA } = process.env;
if (!GH_TOKEN || !REPO || !BASE_SHA) throw new Error("GH_TOKEN, REPO and BASE_SHA must be set");

const journalPath = "packages/core/drizzle/meta/_journal.json";
const res = await fetch(
  `https://api.github.com/repos/${REPO}/contents/${journalPath}?ref=${BASE_SHA}`,
  {
    headers: { authorization: `Bearer ${GH_TOKEN}`, accept: "application/vnd.github.raw+json" },
    signal: AbortSignal.timeout(30_000),
  },
);
if (!res.ok)
  throw new Error(`Cannot read the journal of base ${BASE_SHA}: ${res.status} ${await res.text()}`);

const entries = (text: string) => (JSON.parse(text) as { entries: JournalEntry[] }).entries;
const base = entries(await res.text());
const head = entries(
  readFileSync(fileURLToPath(new URL("../drizzle/meta/_journal.json", import.meta.url)), "utf8"),
);

const problems = prefixProblems(base, head);
if (problems.length > 0) {
  console.error(problems.join("\n"));
  process.exit(1);
}
console.log(`Journal: ${base.length} base entries unchanged, ${head.length - base.length} new.`);
