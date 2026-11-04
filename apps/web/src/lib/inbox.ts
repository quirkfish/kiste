// Eingang (ADR 0012, F-115): Zustand der Ansicht in der Adresse, Gruppen nach Tag, Auswahl, der Punkt „neu“ pro Browser
// und die Threads der Karte „Dein Feedback“. Die Darstellung steht unter `components/inbox/`.
import type { components } from "@kiste/api";
import { ASSET_TYPES, type AssetType, type InboxReason, type InboxSide } from "@kiste/core";
import type { Thread } from "@/lib/comments";
import { formatRelative } from "@/lib/format";

export type InboxEntry = components["schemas"]["InboxEntry"];
export type InboxCounts = components["schemas"]["InboxCounts"];

export type InboxSearch = {
  /** „Wartet auf Agenten“; ohne Angabe gilt „Wartet auf dich“. */
  side?: "agents";
  /** Nur dieses Projekt (Slug). */
  project?: string;
  /** Nur dieser Typ; die API filtert danach nicht, die Ansicht tut es mit den geladenen Einträgen. */
  type?: AssetType;
  /** Der gewählte Eintrag als `projekt/asset`; ohne ihn gilt der erste (am Handy: die Liste). */
  entry?: string;
};

/** Text aus der Adresse; `?project=2024` liest der Router als Zahl, deshalb auch Zahlen annehmen. */
function text(value: unknown) {
  const s = typeof value === "string" || typeof value === "number" ? String(value).trim() : "";
  return s || undefined;
}

/**
 * Zustand aus der Adresse; Unbekanntes und Ungültiges fällt weg, statt die Seite zu brechen. Jeder Schlüssel steht im
 * Ergebnis, auch als `undefined`: Der Router führt die Adresse mit dem Ergebnis zusammen, nur so überschreibt `undefined`
 * einen ungültigen Rohwert.
 */
export function parseInboxSearch(raw: Record<string, unknown>): InboxSearch {
  const entry = text(raw.entry);
  return {
    side: raw.side === "agents" ? "agents" : undefined,
    project: text(raw.project),
    type: ASSET_TYPES.find((type) => type === raw.type),
    // Ein Eintrag heißt `projekt/asset`, also genau ein Schrägstrich.
    entry: entry && entry.split("/").length === 2 && !entry.startsWith("/") ? entry : undefined,
  };
}

/** Welche Liste die Adresse meint. */
export const sideOf = (search: InboxSearch): InboxSide => search.side ?? "me";

export type DayGroup = "today" | "yesterday" | "earlier";
const DAY_GROUPS: readonly DayGroup[] = ["today", "yesterday", "earlier"];

/**
 * Heute, gestern oder früher, nach Kalendertagen in der Zeitzone der Person. Was in der Zukunft liegt (eine Uhr, die
 * vorgeht), zählt als heute: Der Eintrag soll nicht verschwinden.
 */
export function dayGroup(iso: string, now: Date): DayGroup {
  const at = Date.parse(iso);
  const [year, month, day] = [now.getFullYear(), now.getMonth(), now.getDate()];
  if (at >= new Date(year, month, day).getTime()) return "today";
  return at >= new Date(year, month, day - 1).getTime() ? "yesterday" : "earlier";
}

/** Die Einträge nach Tag gruppiert, in der Reihenfolge Heute, Gestern, Früher; leere Gruppen fehlen. */
export function groupByDay<T extends { changedAt: string }>(
  entries: readonly T[],
  now = new Date(),
) {
  const groups: { group: DayGroup; entries: T[] }[] = [];
  for (const group of DAY_GROUPS) {
    const own = entries.filter((entry) => dayGroup(entry.changedAt, now) === group);
    if (own.length > 0) groups.push({ group, entries: own });
  }
  return groups;
}

/** Wann sich ein Eintrag geändert hat: heute relativ („vor 12 Minuten“), gestern die Uhrzeit, früher der Tag. */
export function entryTime(iso: string, locale?: string, now = new Date()): string {
  const group = dayGroup(iso, now);
  if (group === "today") return formatRelative(iso, locale, now.getTime());
  const options: Intl.DateTimeFormatOptions =
    group === "yesterday" ? { timeStyle: "short" } : { day: "numeric", month: "short" };
  return new Intl.DateTimeFormat(locale, options).format(new Date(iso));
}

/**
 * Die Gründe, die ein Eintrag zeigt: „Neue Version“ sagt weniger als „Behebt dein Feedback“ und entfällt, wo beide
 * gelten (die Version, die das Feedback behebt, ist die neue).
 */
export const visibleReasons = (reasons: readonly InboxReason[]) =>
  reasons.filter((reason) => !(reason === "review" && reasons.includes("fix_reported")));

/**
 * Welcher Eintrag gewählt ist: der aus der Adresse (`requested`), wenn die Liste ihn hat; sonst der bisher gewählte
 * (`last`), damit neue Einträge oben nicht wegnehmen, was man liest; ist der verschwunden (entschieden), rückt der
 * nächste an seine Stelle, beim letzten der vorige. Ohne alles der erste.
 */
export function selectEntry(
  refs: readonly string[],
  requested: string | undefined,
  last: { ref: string; index: number } | undefined,
): string | undefined {
  if (requested !== undefined && refs.includes(requested)) return requested;
  if (last === undefined) return refs[0];
  return refs.includes(last.ref) ? last.ref : refs[Math.min(last.index, refs.length - 1)];
}

/** Der Eintrag nach `ref`, sonst der davor (nach einer Entscheidung geht es dorthin); `undefined`, wenn `ref` allein ist oder fehlt. */
export function neighbourRef(refs: readonly string[], ref: string): string | undefined {
  const index = refs.indexOf(ref);
  return index < 0 ? undefined : (refs[index + 1] ?? refs[index - 1]);
}

/**
 * Das Set, das nach einer Entscheidung dran ist: das nächste, das auf ein Urteil wartet, zuerst im selben Projekt. `skip`
 * sind Sets, über die gerade eine Entscheidung unterwegs ist (zurückgehalten, der Server kennt sie noch nicht).
 */
export const nextOpenSet = (
  entries: readonly InboxEntry[],
  current: { id: string; projectSlug: string },
  skip: ReadonlySet<string> = new Set(),
) => {
  const open = entries.filter(
    (entry) =>
      entry.assetId !== current.id &&
      !skip.has(entry.assetId) &&
      entry.reasons.includes("candidates"),
  );
  return open.find((entry) => entry.projectSlug === current.projectSlug) ?? open[0];
};

/** Der Eintrag `step` weiter oder zurück (`J`/`K`); an den Enden bleibt es stehen. */
export function moveSelection(refs: readonly string[], current: string, step: 1 | -1) {
  return refs[Math.min(Math.max(refs.indexOf(current) + step, 0), refs.length - 1)];
}

/**
 * Hat niemand etwas im Fokus? Das ist der Fall, wenn er auf `body` liegt oder auf einem Element, das nicht mehr zu sehen
 * ist: Am Handy verdrängt das Detail die Liste, und die Zeile, die ihn hatte, ist verborgen, bevor der Browser den Fokus
 * von selbst löst.
 */
export function focusLost() {
  const active = document.activeElement;
  return (
    !active ||
    active === document.body ||
    (active instanceof HTMLElement && active.checkVisibility?.() === false)
  );
}

/**
 * Holt den Fokus zu `target` (Standard: die Überschrift des Details oder der leeren Liste), wenn er sonst verloren wäre:
 * Tastatur und Screenreader beginnen dann dort, nicht am Seitenanfang. `root` ist die Seite des Eingangs.
 */
export function recoverFocus(root: ParentNode | null, target = "[data-inbox-focus]") {
  if (!focusLost()) return;
  root?.querySelector<HTMLElement>(target)?.focus({ preventScroll: true });
}

/** Welche Stände der Einträge der Benutzer in diesem Browser gesehen hat: `<Liste>:<Asset-ID>` → `changedAt`. */
export type Seen = Record<string, string>;
/** Je Benutzer: Teilen sich mehrere einen Browser, sieht keiner die Einträge (Asset-IDs) des anderen. */
export const seenStorageKey = (userId: string) => `kiste.user.${userId}.inbox.seen`;
/** Der Schlüssel ohne Benutzer von früher: wird gelöscht, nicht übernommen. */
const LEGACY_SEEN_KEY = "kiste.inbox.seen";
/** So viele Stände merkt sich der Browser höchstens; die ältesten fallen weg (und sind dann wieder „neu“). */
export const SEEN_MAX = 500;

const seenKey = (side: InboxSide, assetId: string) => `${side}:${assetId}`;

/** Ist der Eintrag neu, also noch nicht mit seinem jetzigen Stand (`changedAt`) gesehen? Die Listen zählen je für sich. */
export const isNew = (
  seen: Seen,
  side: InboxSide,
  entry: Pick<InboxEntry, "assetId" | "changedAt">,
) => (seen[seenKey(side, entry.assetId)] ?? "") < entry.changedAt;

/** Vermerkt den Stand als gesehen. Ist er es schon, kommt dasselbe Objekt zurück. */
export function markSeen(
  seen: Seen,
  side: InboxSide,
  entry: Pick<InboxEntry, "assetId" | "changedAt">,
): Seen {
  if (!isNew(seen, side, entry)) return seen;
  const next = { ...seen, [seenKey(side, entry.assetId)]: entry.changedAt };
  if (Object.keys(next).length <= SEEN_MAX) return next;
  // Zeitstempel sind UTC im selben ISO-Format, also ordnet der Textvergleich richtig.
  const newest = Object.entries(next).sort(([, a], [, b]) => (a < b ? 1 : a > b ? -1 : 0));
  return Object.fromEntries(newest.slice(0, SEEN_MAX));
}

/**
 * Der gemerkte Stand des Benutzers; ein kaputter oder gesperrter Speicher (privates Fenster) ist eine leere Liste. Den
 * alten Schlüssel ohne Benutzer löscht das Lesen.
 */
export function loadSeen(userId: string, storage?: Pick<Storage, "getItem" | "removeItem">): Seen {
  try {
    const store = storage ?? localStorage;
    store.removeItem(LEGACY_SEEN_KEY);
    const parsed: unknown = JSON.parse(store.getItem(seenStorageKey(userId)) ?? "{}");
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return {};
    const pairs = Object.entries(parsed).filter(
      (pair): pair is [string, string] => typeof pair[1] === "string",
    );
    return Object.fromEntries(pairs);
  } catch {
    return {};
  }
}

/** Merkt den Stand des Benutzers; scheitert der Speicher, gilt er nur bis zum Neuladen. */
export function saveSeen(userId: string, seen: Seen, storage?: Pick<Storage, "setItem">) {
  try {
    (storage ?? localStorage).setItem(seenStorageKey(userId), JSON.stringify(seen));
  } catch {
    // Der Punkt „neu“ ist eine Bequemlichkeit; ohne Speicher erscheint er nach dem Neuladen wieder.
  }
}

/**
 * Die Threads der Karte „Dein Feedback“: die, an denen die Person beteiligt ist oder in denen jemand sie erwähnt, und
 * zwar die offenen sowie (außer mit `openOnly`) die, die in der aktuellen Version als erledigt gemeldet sind. Was früher
 * erledigt wurde, ist kein Anlass mehr.
 */
export function feedbackThreads(
  threads: readonly Thread[],
  me: { id: string; handle: string } | null | undefined,
  current: number,
  { openOnly = false }: { openOnly?: boolean } = {},
): Thread[] {
  if (!me) return [];
  return threads.filter(({ root, replies }) => {
    const involved = [root, ...replies].some(
      (comment) => comment.author?.id === me.id || comment.mentions.includes(me.handle),
    );
    const wanted =
      root.state === "resolved" ? !openOnly && root.resolvedInVersion === current : true;
    return involved && wanted;
  });
}
