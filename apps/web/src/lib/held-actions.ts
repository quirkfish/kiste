// Held actions (ADR 0020; ADR 0025): "Fits", "Take", "+ Keep" and "None fits" on candidate sets, approving and rejecting
// an asset version, and "All seen" on a project only go to the server after `HOLD_MS`. This is the app's single
// mechanism for everything that can be undone in the first seconds. Until then the server sees nothing, and "Undo" takes
// the action back without a trace. Leaving the page or signing out before that sends it right away (`flush`). Every
// action has its `Idempotency-Key` from the start (ADR 0011): a retry after an error sends the same one, so nothing is
// created twice. A second decision on the same set while the first is still waiting replaces it (double click, change
// of mind). The store belongs to one person (`claim`): if someone else signs in in the same tab, it forgets everything.
// No React; the view reads the state via `subscribe` and `getSnapshot` (`useSyncExternalStore`).
import { newIdempotencyKey } from "@quirkfish/kiste-api";
import type { TFunction } from "i18next";

/** How long the store holds an action. */
export const HOLD_MS = 5000;
/** How long the notice stays after success. */
export const DONE_MS = 6000;

/**
 * The actions: four on a set (ADR 0020; `keep` is not a decision, the other three are), approving and rejecting a
 * version (`approve`, `reject`: "Fits" and "None fits" on an asset without a run, ADR 0025) and "All seen" (`seen`,
 * ADR 0025) on a project.
 */
export type HeldKind = "pass" | "take" | "keep" | "none" | "approve" | "reject" | "seen";

/** The set acted on, as far as notice and links need it. */
export type HeldSet = { id: string; projectSlug: string; slug: string; name: string };

/** The asset version whose status changes (`version`), as far as notice and links need it. */
export type HeldAsset = {
  id: string;
  projectSlug: string;
  slug: string;
  name: string;
  version: number;
};

/**
 * What was acted on: a set, an asset version or a project ("All seen"). Every place that asks for the kind does so with
 * an exhaustive `switch` on `kind` and `unknownTarget` in the `default`: a new kind is a compile error until every place
 * handles it.
 */
export type HeldTarget =
  | ({ kind: "set" } & HeldSet)
  | ({ kind: "asset" } & HeldAsset)
  | { kind: "project"; slug: string; name: string };

/** For the `default` of every `switch` over `HeldTarget.kind`: only compiles when all kinds are handled. */
export function unknownTarget(target: never): never {
  throw new Error(`Unbekanntes Ziel: ${JSON.stringify(target)}`);
}

/** The target's name for the notice. */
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

/** The sentence for an action in notice and row: "Taken: #3", "None fits", "Fits: v3", "Marked as seen". */
export const heldLabel = (t: TFunction, action: Pick<HeldAction, "kind" | "number" | "target">) =>
  t(`sets.held.${action.kind}`, {
    number: action.number,
    version: action.target.kind === "asset" ? action.target.version : undefined,
  });

/**
 * The identity of a target, for comparison: a second action on the same target replaces the waiting one. For an asset
 * the version does not matter: approving first and rejecting afterwards means the same asset.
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
 * Where the notice leads after success: the target (with the version) or the kept asset. `unbuilt`: the pick of a raw
 * set is not built yet (ADR 0021); the target stays as it is until the agent builds a new version, and the notice says
 * so instead of linking.
 */
export type HeldResult =
  { projectSlug: string; slug: string; version?: number } | { unbuilt: true };

export type HeldAction = {
  id: number;
  kind: HeldKind;
  target: HeldTarget;
  /** Number of the candidate: for "Fits" that of the pick shown; missing for "None fits". */
  number?: number;
  /** What the server receives; the store's `send` knows where to. */
  body: unknown;
  /** The `Idempotency-Key`, the same for every attempt. */
  key: string;
  /** Where the action was triggered (an app URL): "Undo" leads back there. */
  from: string;
  /**
   * Only on cast verdicts (ADR 0025): the asset being judged (`assetId`), whether the request goes to its run or to the
   * version. Verdicts on the same asset replace each other while they wait (`hold`). `judges`: the verdict judges the
   * current version, and as long as it has not failed the asset is no longer in "New"; `false` e.g. for "Take" in a raw
   * set (the pick there is not the built version).
   */
  verdictOn?: { assetId: string; judges: boolean };
  /** `held` is waiting, `sending` is in flight, `failed` has failed (the notice stays), `done` has arrived. */
  state: "held" | "sending" | "failed" | "done";
  error?: Error;
  result?: HeldResult;
};

/** What the caller provides; the store assigns number, key and state. */
export type HeldInput = Pick<
  HeldAction,
  "kind" | "target" | "number" | "body" | "from" | "verdictOn"
>;

/**
 * Does `next` replace the waiting action `old`? A decision replaces one on the same target (set, asset version,
 * project); a cast verdict additionally replaces any other on the same asset, even on another kind of target ("Fits"
 * approves the version, "None fits" decides the run): otherwise both would go out and contradict each other.
 * "+ Keep" replaces nothing and is not replaced.
 */
function replaces(next: HeldAction, old: HeldAction) {
  if (old.state !== "held" || next.kind === "keep" || old.kind === "keep") return false;
  if (targetKey(next.target) === targetKey(old.target)) return true;
  return next.verdictOn !== undefined && next.verdictOn.assetId === old.verdictOn?.assetId;
}

/**
 * Sends an action; throws on error. Always with `keepalive`: a request the timer has just sent still completes if the
 * page goes away right after (the bodies are small).
 */
export type HeldSend = (action: HeldAction) => Promise<HeldResult | undefined>;

/** Is the action a decision (everything except "+ Keep" and "All seen"; on a set, one about the set)? */
export const decides = (action: Pick<HeldAction, "kind">) =>
  action.kind !== "keep" && action.kind !== "seen";

/**
 * A store of held actions. `send` sends an action to the server; `holdMs` and `doneMs` are the timeouts (default
 * `HOLD_MS` and `DONE_MS`). After every attempt (successful or failed) it calls the `onSettled` callbacks, e.g. to
 * refetch the lists.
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
  /** Whom the actions belong to (`claim`); `undefined` until someone has said so. */
  let owner: string | undefined;
  const timers = new Map<number, ReturnType<typeof setTimeout>>();
  /** The attempts currently running: `flush` waits for them too. */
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
  /** Sends a waiting or failed action; if it is already running, returns that attempt. */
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
     * Holds an action; it goes out after `holdMs`. A decision replaces one still waiting on the same set (likewise "All
     * seen" on the same project, and a cast verdict any on the same asset, `replaces`): a double click sends it once,
     * and whoever changes their mind within the 5 s only sends the last one.
     */
    hold(input: HeldInput): HeldAction {
      const action: HeldAction = { ...input, id: nextId++, key: makeKey(), state: "held" };
      // The new one replaces any waiting action on the same target and any waiting verdict on the same asset.
      for (const old of actions.filter((a) => replaces(action, a))) stopTimer(old.id);
      publish([...actions.filter((a) => !replaces(action, a)), action]);
      timers.set(
        action.id,
        setTimeout(() => void run(action.id), holdMs),
      );
      return action;
    },
    /** Takes an action back while it is waiting; the server learns nothing. Returns it (otherwise `undefined`). */
    undo(id: number): HeldAction | undefined {
      const action = find(id);
      if (action?.state !== "held") return undefined;
      remove(id);
      return action;
    },
    /** Retries a failed action with the same `Idempotency-Key`. */
    retry(id: number): Promise<void> {
      return find(id)?.state === "failed" ? run(id) : Promise.resolve();
    },
    /** Closes the notice of a failed or arrived action. A waiting or running one stays. */
    dismiss(id: number) {
      const state = find(id)?.state;
      if (state === "failed" || state === "done") remove(id);
    },
    /**
     * Sends everything still waiting right away (leaving the page, signing out) and waits until all is through,
     * including what was already in flight. Failed ones stay failed.
     */
    async flush() {
      await Promise.all([
        ...actions.filter((action) => action.state === "held").map((action) => run(action.id)),
        ...runs.values(),
      ]);
    },
    /** Forgets everything without sending (after signing out: the notices belong to the previous session). */
    clear,
    /**
     * The actions belong to `userId` (the signed-in person). If they belonged to someone else so far (their session
     * expired, someone else signed in in the same tab), the store forgets them without sending: otherwise the new
     * session would send them, or "Try again" would decide in its name.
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
    /** Calls `listener` after every attempt, successful or failed. */
    onSettled(listener: (action: HeldAction) => void) {
      settledListeners.add(listener);
      return () => void settledListeners.delete(listener);
    },
  };
}

export type HeldStore = ReturnType<typeof createHeldStore>;

/**
 * The sets with a decision currently in progress (held, sent or just arrived): "Questions for you" on the start page no
 * longer shows them. A failed one does not count; the set is waiting again.
 */
export const decidingSetIds = (actions: readonly HeldAction[]): ReadonlySet<string> =>
  new Set(
    actions.flatMap((a) =>
      decides(a) && a.target.kind === "set" && a.state !== "failed" ? [a.target.id] : [],
    ),
  );

/** The numbers of a set's candidates currently being kept (not failed yet, not yet visible in the set). */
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

/** At most this many failed notices show at once; older ones wait until a shown one is closed. */
export const MAX_FAILED_NOTICES = 3;

/**
 * The notices that are visible, in the order of the actions: the newest `MAX_FAILED_NOTICES` failed ones (each stays
 * until closed, with "Try again", ADR 0020; the oldest shown one counts the hidden older ones in `more`) plus exactly one
 * more: the newest waiting one, otherwise the newest in flight or arrived. There `more` counts the other waiting ones;
 * "Undo" on the notice takes back the newest. That way no notices pile up over the page after quick verdicts (pass,
 * cast) or a lost connection; hidden ones keep running anyway.
 */
export function noticesOf(actions: readonly HeldAction[]): { action: HeldAction; more: number }[] {
  const held = actions.filter((action) => action.state === "held");
  const lead = held.at(-1) ?? actions.findLast((a) => a.state === "sending" || a.state === "done");
  const failed = actions.filter((action) => action.state === "failed");
  const shownFailed = failed.slice(-MAX_FAILED_NOTICES);
  const hiddenFailed = failed.length - shownFailed.length;
  return actions
    .filter((action) => shownFailed.includes(action) || action === lead)
    .map((action) => ({
      action,
      more:
        action === lead
          ? Math.max(0, held.length - 1)
          : action === shownFailed[0]
            ? hiddenFailed
            : 0,
    }));
}

/**
 * The projects for which "All seen" is currently in progress (held, sent or just arrived): the views no longer show
 * anything there as new. A failed one does not count; what was new is new again.
 */
export const seenProjectSlugs = (actions: readonly HeldAction[]): ReadonlySet<string> =>
  new Set(
    actions.flatMap((a) =>
      a.kind === "seen" && a.target.kind === "project" && a.state !== "failed"
        ? [a.target.slug]
        : [],
    ),
  );
