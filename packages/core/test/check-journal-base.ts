// CI-Schritt „Journal gegen die Basis“ (Job `check`, nur bei pull_request): Die Einträge von `_journal.json` der Basis des
// PR müssen ein unveränderter Präfix der Einträge im Checkout sein (`prefixProblems`). Die Basis kommt über die REST-API,
// weil der Checkout `persist-credentials: false` hat und ein `git fetch` im privaten Repo scheitert.
// Aufruf: `GH_TOKEN=… REPO=owner/name BASE_SHA=… node packages/core/test/check-journal-base.ts`.
// Ist die Basis nicht lesbar, endet das Skript mit Fehler (Node beendet sich bei einer nicht gefangenen Ausnahme mit 1).
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { type JournalEntry, prefixProblems } from "./journal.ts";

const { GH_TOKEN, REPO, BASE_SHA } = process.env;
if (!GH_TOKEN || !REPO || !BASE_SHA)
  throw new Error("GH_TOKEN, REPO und BASE_SHA müssen gesetzt sein");

const journalPath = "packages/core/drizzle/meta/_journal.json";
const res = await fetch(
  `https://api.github.com/repos/${REPO}/contents/${journalPath}?ref=${BASE_SHA}`,
  {
    headers: { authorization: `Bearer ${GH_TOKEN}`, accept: "application/vnd.github.raw+json" },
    signal: AbortSignal.timeout(30_000),
  },
);
if (!res.ok)
  throw new Error(`Journal der Basis ${BASE_SHA} nicht lesbar: ${res.status} ${await res.text()}`);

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
console.log(
  `Journal: ${base.length} Einträge der Basis unverändert, ${head.length - base.length} neu.`,
);
