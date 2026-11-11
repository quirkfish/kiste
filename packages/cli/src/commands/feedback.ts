import type { FeedbackGroup, FeedbackThread, UserRef } from "@kiste/api";
import { FEEDBACK_MAX_PAGE_SIZE } from "@kiste/core";
import { call, createApiClient, resolveConnection } from "../connection.ts";
import type { Context } from "../context.ts";
import { CliError, usageError } from "../errors.ts";
import { describeAnchor, excerpt, formatTime, plain } from "../format.ts";
import { optionsHelp } from "../help.ts";
import { stringOption, timeOption } from "../options.ts";
import type { Command } from "./command.ts";

const who = (user: UserRef | null) => (user ? `@${plain(user.handle)}` : "admin");
const when = (iso: string) => `${formatTime(iso)} UTC`;

/** Jede Zeile des Texts eingerückt, auch nach Zeilenumbrüchen: Ein Kommentar kann keine Kopfzeile nachahmen. */
const indent = (text: string, prefix: string) =>
  text
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((line) => `${prefix}${line}`.trimEnd())
    .join("\n");

const REASONS: Record<string, string> = {
  own_version: "yours",
  mentioned: "you are mentioned",
};

function describeThread(group: FeedbackGroup, thread: FeedbackThread): string {
  const isSet = group.kind === "candidate_set";
  const reasons = thread.reasons.map((reason) => REASONS[reason] ?? plain(reason)).join(", ");
  return [
    `  Thread ${plain(thread.id)}  ${isSet ? "candidate #" : "v"}${thread.version}  (${reasons})  open since ${when(thread.createdAt)}`,
    `    ${plain(thread.url)}`,
    ...(thread.anchor ? [`    Location: ${describeAnchor(thread.anchor, thread.anchorPx)}`] : []),
    ...thread.comments.flatMap((comment) => [
      `    ${who(comment.author)}, ${when(comment.createdAt)}${comment.editedAt ? " (edited)" : ""}:`,
      indent(comment.body, "      "),
    ]),
  ].join("\n");
}

/** Die Gründe einer Entscheidung „Keiner passt“, wie ein Agent sie lesen soll. */
const OUTCOME_REASONS: Record<string, string> = {
  proportions: "proportions",
  style: "style",
  detail: "level of detail",
  prompt: "prompt misunderstood",
  technical: "technical problems",
};

type Decision = NonNullable<FeedbackGroup["decision"]>;

/** Die Zeile `Raw:` eines Rohmaterial-Sets, wenn nichts Bestimmtes zu tun ist. */
const RAW_LINE =
  "    Raw: yes, you build the target's versions from the candidates (kiste set built)";

/**
 * Die Zeilen zur Wahl einer Entscheidung. Eine gebaute Wahl nennt ihre Version im Ziel mit Link. Ein Rohmaterial-Set
 * (ADR 0021) hat eine Zeile `Raw:`. Dort kann die Wahl noch nicht gebaut sein (`version` und `url` `null`, ohne Ziel auch
 * `ref`): Dann sagt `Raw:`, was der Agent tun soll. Bei „Keiner passt“ verwirft Kiste dann die Version des Favoriten,
 * falls es eine gibt. Ein Server vor ADR 0021 schickt kein `raw`: Dann ist kein Set Rohmaterial.
 */
function describePick(group: FeedbackGroup, decision: Decision): string[] {
  const { pick } = decision;
  const raw = group.raw === true ? [RAW_LINE] : [];
  if (!pick) return raw;
  const { number, ref, version, url } = pick;
  if (ref !== null && version !== null && url !== null) {
    return [
      decision.kind === "picked"
        ? `    Pick: ${plain(ref)} v${version}  ${plain(url)}`
        : `    Rejected: ${plain(ref)} v${version} (candidate #${number})  ${plain(url)}`,
      ...raw,
    ];
  }
  if (decision.kind !== "picked") {
    return [
      `    Pick: #${number} (not built yet; the version of your favorite in the target is rejected instead, if there is one)`,
      ...raw,
    ];
  }
  const build = ref === null ? "the asset" : `a new version of ${plain(ref)}`;
  const asset = ref === null ? " --asset <project/asset>" : "";
  return [
    `    Pick: #${number} (not built yet)`,
    `    Raw: build ${build} from #${number}, push it, report it with kiste set built ${plain(group.ref)} ${number}${asset}, then resolve the thread`,
  ];
}

/**
 * Was ein Mensch über ein Set entschieden hat (ADR 0020): einen Kandidaten gewählt (`picked`) oder „Keiner passt“
 * (`none`), mit der Wahl im Ziel, dem Favoriten des Agenten, Gründen und Notiz. Die Zeile heißt `Pick:`, nicht
 * „aktuelle Version“: Nach „Passt“ kann eine spätere Version des Ziels aktuell sein (ADR 0021).
 */
function describeDecision(group: FeedbackGroup, decision: Decision): string {
  const { pick, favorite } = decision;
  const reasons = decision.reasons.map((reason) => OUTCOME_REASONS[reason] ?? plain(reason));
  const yours =
    favorite === null
      ? ""
      : pick?.number === favorite
        ? " (your favorite)"
        : ` (your favorite was #${favorite})`;
  const head =
    decision.kind === "picked"
      ? `  Decision: picked${pick ? ` #${pick.number}${yours}` : ""}, by ${who(decision.by)}, ${when(decision.at)}`
      : `  Decision: none fits, by ${who(decision.by)}, ${when(decision.at)}`;
  return [
    head,
    ...describePick(group, decision),
    ...(reasons.length > 0 ? [`    Reasons: ${reasons.join(", ")}`] : []),
    ...(decision.note.trim() === "" ? [] : ["    Note:", indent(decision.note, "      ")]),
  ].join("\n");
}

function describeGroup(group: FeedbackGroup): string {
  const isSet = group.kind === "candidate_set";
  const kind = isSet
    ? "candidate set"
    : `asset, v${group.currentVersion ?? "-"}, ${plain(String(group.status ?? "-"))}`;
  const lines = [`${plain(group.ref)}  ${plain(group.name)}  (${kind})`, `  ${plain(group.url)}`];
  // Vor den Threads: Die Entscheidung über das Set ist das, was der Agent zuerst wissen muss.
  if (group.decision) lines.push(describeDecision(group, group.decision));
  for (const thread of group.threads) lines.push(describeThread(group, thread));
  if (group.rejection) {
    const { rejection } = group;
    lines.push(
      `  Rejected v${rejection.version} by ${who(rejection.rejectedBy)}${rejection.rejectedAt ? `, ${when(rejection.rejectedAt)}` : ""}${rejection.reason ? `: ${excerpt(rejection.reason, 300)}` : ""}`,
      `    ${plain(rejection.url)}`,
    );
  }
  return lines.join("\n");
}

/**
 * Wie ein Wert in der Shell erscheint: nur Anführungszeichen, wenn ein Zeichen sonst etwas bedeutete. Zuvor `plain`:
 * Ein Zeilenumbruch im Wert (der Server schickt `nextSince`, der Benutzer `--project`) schleuste sonst eine Zeile in das
 * mehrzeilige Ergebnis.
 */
const shellWord = (value: string) => {
  const text = plain(value);
  return /^[\w.@%+=:,/-]+$/.test(text) ? text : `'${text.replaceAll("'", "'\\''")}'`;
};

const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** Die Vereinigung zweier Listen nach ID; bei derselben ID gilt `later`. Sortiert nach `order`, wie der Server es tut. */
function mergeById<T>(
  earlier: T[],
  later: T[],
  id: (item: T) => string,
  order: (item: T) => string,
): T[] {
  const known = new Set(later.map(id));
  return [...later, ...earlier.filter((item) => !known.has(id(item)))].sort((a, b) =>
    byText(order(a), order(b)),
  );
}

/**
 * Zwei Fassungen derselben Gruppe, die beim Blättern auf zwei Seiten kamen. Die spätere ist die neuere Sicht, aber die
 * Zusage des Servers (#51) ist, dass nichts verloren geht, und eine nur in der früheren Fassung offene Sache (ein Thread,
 * der erst nach der ersten Seite erledigt oder erneut geändert wurde) darf nicht aus diesem und dem nächsten Abruf fallen.
 * Darum die Vereinigung: Threads nach ID, mit dem Stand der späteren Fassung, wo beide den Thread haben; Verwerfung und
 * Entscheidung der späteren, sonst die der früheren. Ein gerade erledigter Thread steht so höchstens einmal noch als
 * offen da.
 */
function mergeGroups(earlier: FeedbackGroup, later: FeedbackGroup): FeedbackGroup {
  return {
    ...later,
    oldestAt: byText(earlier.oldestAt, later.oldestAt) <= 0 ? earlier.oldestAt : later.oldestAt,
    threads: mergeById(
      earlier.threads,
      later.threads,
      (t) => t.id,
      (t) => t.createdAt,
    ),
    rejection: later.rejection ?? earlier.rejection,
    decision: later.decision ?? earlier.decision,
  };
}

/**
 * Alle Seiten von `GET /feedback/open`: Die erste mit `project` und `since`, jede weitere nur mit dem Cursor, der beides
 * trägt (Angaben dazu im Request zählen dann nicht). Alle Seiten haben dasselbe `nextSince`, das der ersten gilt. Ändert
 * sich während des Blätterns etwas, kann eine Gruppe auf einer späteren Seite noch einmal kommen (es fehlt aber keine):
 * Dann stehen beide Fassungen vereinigt an der Stelle der ersten da (`mergeGroups`).
 */
async function fetchFeedback(ctx: Context, filter: { project?: string; since?: string }) {
  const connection = await resolveConnection(ctx);
  const { api } = createApiClient(ctx, connection);
  const fetchPage = (cursor?: string) =>
    call(
      connection.server,
      api.GET("/feedback/open", {
        params: { query: { limit: FEEDBACK_MAX_PAGE_SIZE, ...(cursor ? { cursor } : filter) } },
      }),
    );

  let page = await fetchPage();
  const { nextSince } = page;
  const groups = new Map<string, FeedbackGroup>();
  const cursors = new Set<string>();
  for (;;) {
    for (const group of page.items) {
      const earlier = groups.get(group.assetId);
      groups.set(group.assetId, earlier ? mergeGroups(earlier, group) : group);
    }
    if (!page.nextCursor) break;
    // Ein Server, der denselben Cursor noch einmal nennt, ließe die Schleife ewig laufen.
    if (cursors.has(page.nextCursor)) {
      throw new CliError(
        "server",
        `${connection.server} sent the same page cursor twice. Try again later.`,
      );
    }
    cursors.add(page.nextCursor);
    page = await fetchPage(page.nextCursor);
  }
  return { groups: [...groups.values()], nextSince };
}

export const feedback: Command = {
  name: "feedback",
  summary: "Show your open feedback: comments, rejections, decisions on your candidate sets",
  usage: "feedback",
  details: [
    "What you should work on next, as the user of your token: open comment threads on versions and candidates you",
    "created or where you are @mentioned, rejected versions that are still current, and what a human decided on",
    "candidate sets with your candidates. Grouped by asset or candidate set, each with its link.",
    "",
    "A candidate set can carry the decision a human took on it (after you marked a favorite with kiste set favorite):",
    "  Decision: picked #3 (your favorite was #2), by @rainer, …   #3 counts; its version in the target is on the",
    "                                                              next line (Pick: project/asset vN)",
    "  Decision: none fits, by @rainer, …                         no candidate fits; the pick's version is rejected",
    'A candidate the human took ("Take") is now the current version of the target. "Looks good" only confirms the',
    "pick and leaves the current version as it is, e.g. a version you uploaded after your favorite.",
    "picked shows up once (within --since, without it the last 7 days). If the human picked another candidate than",
    'your favorite, the set has an open thread "Gewählt: #3 statt deines Favoriten #2." on that candidate (in the',
    "set's group: Thread <id>  candidate #3): follow up, then kiste comment --resolve <id>. A new pick or none fits",
    "resolves it. none fits stays here until you create a follow-up set that names its origin:",
    '  kiste set create <project> "<name>" --derived-from <project/set>#<n>[,#<m>…]',
    "A decided set takes no more favorites or candidates.",
    "In a raw-material set (kiste set create --raw) the decision has a line Raw: and Kiste never copies a candidate: a",
    "human can take one you have not built yet. The decision then has the lines Pick: #3 (not built yet) and Raw: (what",
    'to do), and the thread on #3 reads "Gewählt: #3 statt deines Favoriten #1. Bau daraus eine neue Version." Check',
    "that it is still open (else the human picked again), build the asset from #3, push it to the target with --provenance",
    `'{"sources": ["<project/set>#3"]}', report it with kiste set built <project/set> 3, then kiste comment --resolve`,
    "<id>. Until then the target stays as it is.",
    "",
    "Options:",
    optionsHelp([
      ["--project <slug>", "Only this project"],
      [
        "--since <time>",
        "Only what changed since then: a date or a time with a time zone, usually the nextSince of the last call",
      ],
    ]),
    "",
    "The server keeps no position for you. To poll in a loop, pass the nextSince of one call as --since of the next",
    "(a change then shows up in exactly one call). Without --since you get everything open and the decisions picked",
    "of the last 7 days. Every page is fetched; the groups and one nextSince come at once.",
    "A thread's id works with: kiste comment --reply <id> <text> and kiste comment --resolve <id>.",
    "",
    "A thread that points to a spot of the version has a Location line. The comment is about exactly that spot:",
    "  Location: x 0.61 · y 0.56 (px 624/573)             image: 0-1 from the top left, then the pixel of the main file",
    "  Location: 0:42-0:48                                audio, video: from and to (m:ss)",
    "  Location: lines 12-14: “const x = 1;”              text: 1-based lines, with the marked text",
    "  Location: node Hull_Aft · x 1.24 y 0.31 z -0.4 m   3D model: glTF node and position in meters (Y up)",
    "To look at it, download the file (kiste pull <project/asset> --version <n>) and open it at the pixel.",
    "Your own comment can point to a spot too: kiste comment --help.",
    "",
    "With --json the output is {groups, nextSince}; the groups are as the API returns them (a thread's anchor and",
    "anchorPx hold the exact values; both are null for a comment without a spot; a set's decision is the decision of a",
    "human, null without one; its pick has version and url null while it is not built, ref null while the set has no",
    "target).",
    "Needs a token of a user; the admin token has no feedback.",
  ].join("\n"),
  options: {
    project: { type: "string" },
    since: { type: "string" },
  },
  async run(ctx, { values, positionals }) {
    if (positionals.length > 0) {
      throw usageError(
        "feedback takes no arguments; narrow it with --project <slug> or --since <time>.",
      );
    }
    const project = stringOption(values, "project");
    const since = timeOption(values, "since");
    const { groups, nextSince } = await fetchFeedback(ctx, { project, since });

    const next = `kiste feedback --since ${shellWord(nextSince)}${project === undefined ? "" : ` --project ${shellWord(project)}`}`;
    const head = since ? `Open feedback, changed since ${when(since)}` : "Open feedback";
    ctx.out.result(
      { groups, nextSince },
      [
        groups.length === 0
          ? `${head}: nothing.`
          : `${head}: ${groups.length} ${groups.length === 1 ? "group" : "groups"}.\n\n${groups.map(describeGroup).join("\n\n")}`,
        "",
        `Next call: ${next}`,
      ].join("\n"),
    );
  },
};
