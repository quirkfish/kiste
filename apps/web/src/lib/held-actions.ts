// Zurückgehaltene Aktionen (ADR 0020, #294; ADR 0025): „Passt“, „Nehmen“, „+ Behalten“ und „Keiner passt“ an Kandidaten-Sets
// und „Alles gesehen“ an einem Projekt gehen erst nach `HOLD_MS` zum Server. Das ist der eine Mechanismus der App für alles,
// was sich in den ersten Sekunden zurücknehmen lässt. Bis dahin sieht der Server nichts, und „Rückgängig“ nimmt die Aktion spurlos zurück.
// Wer die Seite vorher verlässt oder sich abmeldet, schickt sie sofort (`flush`). Jede Aktion hat von Anfang an ihren
// `Idempotency-Key` (ADR 0011): Ein zweiter Versuch nach einem Fehler schickt denselben, so entsteht nichts doppelt.
// Eine zweite Entscheidung am selben Set, solange die erste noch wartet, ersetzt sie (Doppelklick, umentschieden). Der
// Speicher gehört einer Person (`claim`): Meldet sich im selben Tab jemand anderes an, vergisst er alles.
// Ohne React; die Ansicht liest den Stand über `subscribe` und `getSnapshot` (`useSyncExternalStore`).
import { newIdempotencyKey } from "@kiste/api";

/** So lange hält der Speicher eine Aktion zurück. */
export const HOLD_MS = 5000;
/** So lange steht der Hinweis nach dem Erfolg. */
export const DONE_MS = 6000;

/**
 * Die Aktionen: vier an einem Set (ADR 0020; `keep` ist keine Entscheidung, die anderen drei sind es) und „Alles gesehen“
 * (`seen`, ADR 0025) an einem Projekt.
 */
export type HeldKind = "pass" | "take" | "keep" | "none" | "seen";

/** Das Set, an dem gehandelt wurde, so weit Hinweis und Links es brauchen. */
export type HeldSet = { id: string; projectSlug: string; slug: string; name: string };

/**
 * Woran gehandelt wurde: ein Set oder ein Projekt („Alles gesehen“). Jede Stelle, die nach der Art fragt, tut es mit einem
 * erschöpfenden `switch` auf `kind`: Eine neue Art (etwa ein Asset) ist ein Übersetzungsfehler, bis alle Stellen sie kennen.
 */
export type HeldTarget =
  | ({ kind: "set" } & HeldSet)
  | { kind: "project"; slug: string; name: string };

/** Der Name des Ziels für den Hinweis. */
export function targetName(target: HeldTarget): string {
  switch (target.kind) {
    case "set":
    case "project":
      return target.name;
  }
}

/** Wer ein Ziel ist, für den Vergleich: Eine zweite Aktion am selben Ziel ersetzt die wartende. */
function targetKey(target: HeldTarget): string {
  switch (target.kind) {
    case "set":
      return `set:${target.id}`;
    case "project":
      return `project:${target.slug}`;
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
  /** `held` wartet, `sending` ist unterwegs, `failed` ist gescheitert (der Hinweis bleibt), `done` ist angekommen. */
  state: "held" | "sending" | "failed" | "done";
  error?: Error;
  result?: HeldResult;
};

/** Was der Aufrufer angibt; Nummer, Schlüssel und Zustand vergibt der Speicher. */
export type HeldInput = Pick<HeldAction, "kind" | "target" | "number" | "body" | "from">;

/**
 * Schickt eine Aktion; wirft bei einem Fehler. Immer mit `keepalive`: Auch eine Anfrage, die die Frist eben losgeschickt
 * hat, läuft zu Ende, wenn die Seite gleich danach geht (die Bodies sind klein).
 */
export type HeldSend = (action: HeldAction) => Promise<HeldResult | undefined>;

/** Ist die Aktion eine Entscheidung über das Set (alles außer „+ Behalten“)? */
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
  /** Die Aktionen ohne `id`, noch nicht veröffentlicht: `hold` ersetzt und fügt in einem Zug hinzu. */
  function without(id: number) {
    stopTimer(id);
    return actions.filter((action) => action.id !== id);
  }
  const remove = (id: number) => publish(without(id));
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
     * Hält eine Aktion zurück; nach `holdMs` geht sie raus. Eine Entscheidung ersetzt eine, die am selben Set noch wartet (ebenso „Alles gesehen“ am selben Projekt):
     * Ein Doppelklick schickt sie einmal, und wer es sich in den 5 s anders überlegt, schickt nur das Letzte.
     */
    hold(input: HeldInput): HeldAction {
      const action: HeldAction = { ...input, id: nextId++, key: makeKey(), state: "held" };
      const replaced =
        action.kind === "keep"
          ? undefined
          : actions.find(
              (a) =>
                a.state === "held" &&
                a.kind !== "keep" &&
                targetKey(a.target) === targetKey(action.target),
            );
      publish([...(replaced ? without(replaced.id) : actions), action]);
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

/** So viele Hinweise stehen höchstens übereinander, die jüngsten (siehe `shownNotices`). */
const SHOWN_NOTICES = 3;

/**
 * Die Aktionen, deren Hinweis zu sehen ist: alle wartenden und gescheiterten, von den übrigen (unterwegs, angekommen) die
 * unter den jüngsten `SHOWN_NOTICES`. Nur am Hinweis gibt es „Rückgängig“ und „Erneut versuchen“, und ein gescheiterter
 * bleibt stehen, bis man ihn schließt (ADR 0020); ausgeblendete laufen trotzdem weiter.
 */
export const shownNotices = (actions: readonly HeldAction[]) =>
  actions.filter(
    (action, index) =>
      action.state === "held" ||
      action.state === "failed" ||
      index >= actions.length - SHOWN_NOTICES,
  );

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
