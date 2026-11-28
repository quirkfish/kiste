// Zurückgehaltene Aktionen (ADR 0020, #294; ADR 0025): „Passt“, „Nehmen“, „+ Behalten“ und „Keiner passt“ an Kandidaten-Sets,
// Freigeben und Verwerfen einer Version eines Assets und „Alles gesehen“ an einem Projekt gehen erst nach `HOLD_MS` zum Server. Das ist der eine Mechanismus der App für alles,
// was sich in den ersten Sekunden zurücknehmen lässt. Bis dahin sieht der Server nichts, und „Rückgängig“ nimmt die Aktion spurlos zurück.
// Wer die Seite vorher verlässt oder sich abmeldet, schickt sie sofort (`flush`). Jede Aktion hat von Anfang an ihren
// `Idempotency-Key` (ADR 0011): Ein zweiter Versuch nach einem Fehler schickt denselben, so entsteht nichts doppelt.
// Eine zweite Entscheidung am selben Set, solange die erste noch wartet, ersetzt sie (Doppelklick, umentschieden). Der
// Speicher gehört einer Person (`claim`): Meldet sich im selben Tab jemand anderes an, vergisst er alles.
// Ohne React; die Ansicht liest den Stand über `subscribe` und `getSnapshot` (`useSyncExternalStore`).
import { newIdempotencyKey } from "@kiste/api";
import type { TFunction } from "i18next";

/** So lange hält der Speicher eine Aktion zurück. */
export const HOLD_MS = 5000;
/** So lange steht der Hinweis nach dem Erfolg. */
export const DONE_MS = 6000;

/**
 * Die Aktionen: vier an einem Set (ADR 0020; `keep` ist keine Entscheidung, die anderen drei sind es), Freigeben und
 * Verwerfen einer Version (`approve`, `reject`: „Passt“ und „Keiner passt“ an einem Asset ohne Lauf, ADR 0025) und „Alles
 * gesehen“ (`seen`, ADR 0025) an einem Projekt.
 */
export type HeldKind = "pass" | "take" | "keep" | "none" | "approve" | "reject" | "seen";

/** Das Set, an dem gehandelt wurde, so weit Hinweis und Links es brauchen. */
export type HeldSet = { id: string; projectSlug: string; slug: string; name: string };

/** Die Version eines Assets, deren Status sich ändert (`version`), so weit Hinweis und Links es brauchen. */
export type HeldAsset = {
  id: string;
  projectSlug: string;
  slug: string;
  name: string;
  version: number;
};

/**
 * Woran gehandelt wurde: ein Set, eine Version eines Assets oder ein Projekt („Alles gesehen“). Jede Stelle, die nach der
 * Art fragt, tut es mit einem erschöpfenden `switch` auf `kind` und `unknownTarget` im `default`: Eine neue Art ist ein
 * Übersetzungsfehler, bis alle Stellen sie kennen.
 */
export type HeldTarget =
  | ({ kind: "set" } & HeldSet)
  | ({ kind: "asset" } & HeldAsset)
  | { kind: "project"; slug: string; name: string };

/** Für den `default` jedes `switch` über `HeldTarget.kind`: übersetzt nur, wenn alle Arten behandelt sind. */
export function unknownTarget(target: never): never {
  throw new Error(`Unbekanntes Ziel: ${JSON.stringify(target)}`);
}

/** Der Name des Ziels für den Hinweis. */
export function targetName(target: HeldTarget): string {
  switch (target.kind) {
    case "set":
    case "asset":
    case "project":
      return target.name;
    default:
      return unknownTarget(target);
  }
}

/** Der Satz zu einer Aktion für Hinweis und Zeile: „Genommen: #3“, „Keiner passt“, „Passt: v3“, „Als gesehen markiert“. */
export const heldLabel = (t: TFunction, action: Pick<HeldAction, "kind" | "number" | "target">) =>
  t(`sets.held.${action.kind}`, {
    number: action.number,
    version: action.target.kind === "asset" ? action.target.version : undefined,
  });

/**
 * Wer ein Ziel ist, für den Vergleich: Eine zweite Aktion am selben Ziel ersetzt die wartende. Bei einem Asset zählt die
 * Version nicht: Wer erst freigibt und dann verwirft, meint dasselbe Asset.
 */
function targetKey(target: HeldTarget): string {
  switch (target.kind) {
    case "set":
      return `set:${target.id}`;
    case "asset":
      return `asset:${target.id}`;
    case "project":
      return `project:${target.slug}`;
    default:
      return unknownTarget(target);
  }
}

/**
 * Wohin der Hinweis nach dem Erfolg führt: das Ziel (mit der Version) oder das behaltene Asset. `unbuilt`: Die Wahl eines
 * Rohmaterial-Sets ist noch nicht gebaut (ADR 0021); das Ziel bleibt, wie es ist, bis der Agent eine neue Version baut,
 * und der Hinweis sagt das statt eines Links.
 */
export type HeldResult =
  | { projectSlug: string; slug: string; version?: number }
  | { unbuilt: true };

export type HeldAction = {
  id: number;
  kind: HeldKind;
  target: HeldTarget;
  /** Nummer des Kandidaten: bei „Passt“ die der angezeigten Wahl; bei „Keiner passt“ fehlt sie. */
  number?: number;
  /** Was der Server bekommt; `send` des Speichers weiß, wohin. */
  body: unknown;
  /** Der `Idempotency-Key`, für jeden Versuch derselbe. */
  key: string;
  /** Wo die Aktion ausgelöst wurde (eine Adresse der App): „Rückgängig“ führt dorthin zurück. */
  from: string;
  /**
   * Nur an Urteilen der Besetzung (ADR 0025): das Asset, über das geurteilt wird (`assetId`), gleich ob die Anfrage an
   * dessen Lauf oder an die Version geht. Urteile über dasselbe Asset ersetzen einander, solange sie warten (`hold`).
   * `judges`: Das Urteil beurteilt die aktuelle Version, und solange es nicht gescheitert ist, steht das Asset nicht mehr
   * in „Neu“; `false` etwa bei „Nehmen“ im Rohmaterial-Set (die Wahl ist dort nicht die gebaute Version).
   */
  verdictOn?: { assetId: string; judges: boolean };
  /** `held` wartet, `sending` ist unterwegs, `failed` ist gescheitert (der Hinweis bleibt), `done` ist angekommen. */
  state: "held" | "sending" | "failed" | "done";
  error?: Error;
  result?: HeldResult;
};

/** Was der Aufrufer angibt; Nummer, Schlüssel und Zustand vergibt der Speicher. */
export type HeldInput = Pick<
  HeldAction,
  "kind" | "target" | "number" | "body" | "from" | "verdictOn"
>;

/**
 * Ersetzt `next` die wartende Aktion `old`? Eine Entscheidung ersetzt eine am selben Ziel (Set, Version eines Assets,
 * Projekt); ein Urteil der Besetzung zusätzlich jedes andere über dasselbe Asset, auch an einer anderen Art Ziel („Passt“
 * gibt die Version frei, „Keiner passt“ entscheidet den Lauf): Sonst gingen beide raus und widersprächen sich.
 * „+ Behalten“ ersetzt nichts und wird nicht ersetzt.
 */
function replaces(next: HeldAction, old: HeldAction) {
  if (old.state !== "held" || next.kind === "keep" || old.kind === "keep") return false;
  if (targetKey(next.target) === targetKey(old.target)) return true;
  return next.verdictOn !== undefined && next.verdictOn.assetId === old.verdictOn?.assetId;
}

/**
 * Schickt eine Aktion; wirft bei einem Fehler. Immer mit `keepalive`: Auch eine Anfrage, die die Frist eben losgeschickt
 * hat, läuft zu Ende, wenn die Seite gleich danach geht (die Bodies sind klein).
 */
export type HeldSend = (action: HeldAction) => Promise<HeldResult | undefined>;

/** Ist die Aktion eine Entscheidung (alles außer „+ Behalten“ und „Alles gesehen“; an einem Set eine über das Set)? */
export const decides = (action: Pick<HeldAction, "kind">) =>
  action.kind !== "keep" && action.kind !== "seen";

/**
 * Ein Speicher zurückgehaltener Aktionen. `send` schickt eine Aktion zum Server; `holdMs` und `doneMs` sind die Fristen
 * (Standard `HOLD_MS` und `DONE_MS`). Nach jedem Versuch (gelungen oder gescheitert) ruft er die Rückrufe von
 * `onSettled`, etwa um die Listen neu zu laden.
 */
export function createHeldStore({
  send,
  holdMs = HOLD_MS,
  doneMs = DONE_MS,
  makeKey = newIdempotencyKey,
}: {
  send: HeldSend;
  holdMs?: number;
  doneMs?: number;
  makeKey?: () => string;
}) {
  let actions: readonly HeldAction[] = [];
  let nextId = 1;
  /** Wem die Aktionen gehören (`claim`); `undefined`, solange es niemand gesagt hat. */
  let owner: string | undefined;
  const timers = new Map<number, ReturnType<typeof setTimeout>>();
  /** Die Versuche, die gerade laufen: `flush` wartet auch auf sie. */
  const runs = new Map<number, Promise<void>>();
  const listeners = new Set<() => void>();
  const settledListeners = new Set<(action: HeldAction) => void>();

  const find = (id: number) => actions.find((action) => action.id === id);
  function publish(next: readonly HeldAction[]) {
    actions = next;
    for (const listener of listeners) listener();
  }
  const update = (id: number, patch: Partial<HeldAction>) =>
    publish(actions.map((action) => (action.id === id ? { ...action, ...patch } : action)));
  function stopTimer(id: number) {
    clearTimeout(timers.get(id));
    timers.delete(id);
  }
  function remove(id: number) {
    stopTimer(id);
    publish(actions.filter((action) => action.id !== id));
  }
  function clear() {
    for (const id of timers.keys()) stopTimer(id);
    publish([]);
  }

  async function attempt(id: number) {
    const action = find(id);
    if (!action) return;
    update(id, { state: "sending", error: undefined });
    try {
      const result = await send({ ...action, state: "sending" });
      if (!find(id)) return;
      update(id, { state: "done", result });
      timers.set(
        id,
        setTimeout(() => remove(id), doneMs),
      );
    } catch (error) {
      if (!find(id)) return;
      update(id, {
        state: "failed",
        error: error instanceof Error ? error : new Error(String(error)),
      });
    }
    const settled = find(id);
    if (settled) for (const listener of settledListeners) listener(settled);
  }
  /** Schickt eine wartende oder gescheiterte Aktion; läuft sie schon, gibt es deren Versuch zurück. */
  function run(id: number): Promise<void> {
    const running = runs.get(id);
    if (running) return running;
    const state = find(id)?.state;
    if (state !== "held" && state !== "failed") return Promise.resolve();
    stopTimer(id);
    const promise = attempt(id).finally(() => runs.delete(id));
    runs.set(id, promise);
    return promise;
  }

  return {
    /**
     * Hält eine Aktion zurück; nach `holdMs` geht sie raus. Eine Entscheidung ersetzt eine, die am selben Set noch wartet (ebenso „Alles gesehen“ am selben Projekt, ein Urteil der Besetzung jedes über dasselbe Asset, `replaces`):
     * Ein Doppelklick schickt sie einmal, und wer es sich in den 5 s anders überlegt, schickt nur das Letzte.
     */
    hold(input: HeldInput): HeldAction {
      const action: HeldAction = { ...input, id: nextId++, key: makeKey(), state: "held" };
      // Die neue ersetzt jede wartende am selben Ziel und jedes wartende Urteil über dasselbe Asset.
      for (const old of actions.filter((a) => replaces(action, a))) stopTimer(old.id);
      publish([...actions.filter((a) => !replaces(action, a)), action]);
      timers.set(
        action.id,
        setTimeout(() => void run(action.id), holdMs),
      );
      return action;
    },
    /** Nimmt eine Aktion zurück, solange sie wartet; der Server erfährt nichts. Gibt sie zurück (sonst `undefined`). */
    undo(id: number): HeldAction | undefined {
      const action = find(id);
      if (action?.state !== "held") return undefined;
      remove(id);
      return action;
    },
    /** Versucht eine gescheiterte Aktion noch einmal, mit demselben `Idempotency-Key`. */
    retry(id: number): Promise<void> {
      return find(id)?.state === "failed" ? run(id) : Promise.resolve();
    },
    /** Schließt den Hinweis einer gescheiterten oder angekommenen Aktion. Eine wartende oder laufende bleibt. */
    dismiss(id: number) {
      const state = find(id)?.state;
      if (state === "failed" || state === "done") remove(id);
    },
    /**
     * Schickt alles, was noch wartet, sofort (Seite verlassen, Abmelden) und wartet, bis alles durch ist, auch was schon
     * unterwegs war. Gescheiterte bleiben gescheitert.
     */
    async flush() {
      await Promise.all([
        ...actions.filter((action) => action.state === "held").map((action) => run(action.id)),
        ...runs.values(),
      ]);
    },
    /** Vergisst alles ohne zu senden (nach dem Abmelden: die Hinweise gehören der Sitzung davor). */
    clear,
    /**
     * Die Aktionen gehören `userId` (die angemeldete Person). Gehörten sie bisher einer anderen (deren Sitzung lief ab, im
     * selben Tab meldete sich jemand anderes an), vergisst der Speicher sie ohne zu senden: Sonst schickte die neue Sitzung
     * sie, oder „Erneut versuchen“ entschiede in ihrem Namen.
     */
    claim(userId: string) {
      if (owner !== undefined && owner !== userId) clear();
      owner = userId;
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    getSnapshot: () => actions,
    /** Ruft `listener` nach jedem Versuch, gelungen oder gescheitert. */
    onSettled(listener: (action: HeldAction) => void) {
      settledListeners.add(listener);
      return () => void settledListeners.delete(listener);
    },
  };
}

export type HeldStore = ReturnType<typeof createHeldStore>;

/**
 * Die Sets, über die gerade eine Entscheidung unterwegs ist (zurückgehalten, gesendet oder eben angekommen): Der Eingang
 * zeigt sie nicht mehr, und „weiter“ überspringt sie. Eine gescheiterte zählt nicht, das Set wartet wieder.
 */
export const decidingSetIds = (actions: readonly HeldAction[]): ReadonlySet<string> =>
  new Set(
    actions.flatMap((a) =>
      decides(a) && a.target.kind === "set" && a.state !== "failed" ? [a.target.id] : [],
    ),
  );

/** Die Nummern der Kandidaten eines Sets, die gerade behalten werden (noch nicht gescheitert, noch nicht im Set zu sehen). */
export const keepingNumbers = (
  actions: readonly HeldAction[],
  setId: string,
): ReadonlySet<number> =>
  new Set(
    actions
      .filter(
        (a) =>
          a.kind === "keep" &&
          a.target.kind === "set" &&
          a.target.id === setId &&
          a.state !== "failed",
      )
      .flatMap((a) => (a.number === undefined ? [] : [a.number])),
  );

/**
 * Die Hinweise, die zu sehen sind, in der Reihenfolge der Aktionen: jede gescheiterte (sie bleibt, bis man sie schließt, mit
 * „Erneut versuchen“, ADR 0020) und dazu genau einer: der jüngste wartende, sonst der jüngste unterwegs oder angekommene.
 * `more` zählt die übrigen wartenden; „Rückgängig“ am Hinweis nimmt den jüngsten zurück. So stapeln sich nach schnellen
 * Urteilen (Durchgang, Eingang) keine Hinweise über der Seite; ausgeblendete laufen trotzdem weiter.
 */
export function noticesOf(actions: readonly HeldAction[]): { action: HeldAction; more: number }[] {
  const held = actions.filter((action) => action.state === "held");
  const lead = held.at(-1) ?? actions.findLast((a) => a.state === "sending" || a.state === "done");
  return actions
    .filter((action) => action.state === "failed" || action === lead)
    .map((action) => ({ action, more: action === lead ? Math.max(0, held.length - 1) : 0 }));
}

/**
 * Die Projekte, für die „Alles gesehen“ gerade unterwegs ist (zurückgehalten, gesendet oder eben angekommen): Die Ansichten
 * zeigen dort nichts mehr als neu. Eine gescheiterte zählt nicht, das Neue ist wieder neu.
 */
export const seenProjectSlugs = (actions: readonly HeldAction[]): ReadonlySet<string> =>
  new Set(
    actions.flatMap((a) =>
      a.kind === "seen" && a.target.kind === "project" && a.state !== "failed"
        ? [a.target.slug]
        : [],
    ),
  );
