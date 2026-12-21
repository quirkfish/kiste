import { type RefObject, useEffect, useRef, useState, useSyncExternalStore } from "react";

/** A value that follows the input value only once it has been quiet for `delay` ms. */
export function useDebounced<T>(value: T, delay = 200): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const id = setTimeout(() => setDebounced(value), delay);
    return () => clearTimeout(id);
  }, [value, delay]);
  return debounced;
}

type Texts = Record<string, string>;

const trimmed = <T extends Texts>(texts: T) =>
  Object.fromEntries(Object.entries(texts).map(([key, text]) => [key, text.trim()])) as T;
const same = (a: Texts, b: Texts) => Object.keys(a).every((key) => a[key] === b[key]);

/**
 * Text inputs whose values live in the URL: the drafts belong to the fields and are applied together (so no field
 * overwrites another's change) after `delay` ms of quiet, or right away via `flush` (Enter, leaving a field). Drafts
 * changed with `hold` wait for `flush` (or the next `edit`). If the values change from outside (back button, link), they
 * replace the drafts and discard a pending apply.
 */
export function useDraft<T extends Texts>(value: T, commit: (value: T) => void, delay = 300) {
  const [draft, setDraft] = useState(value);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  // Values we applied last ourselves: their echo from the URL must not overwrite new input.
  const committed = useRef(value);
  const onCommit = useRef(commit);
  onCommit.current = commit;

  useEffect(() => {
    if (same(value, committed.current)) return;
    clearTimeout(timer.current);
    timer.current = undefined;
    committed.current = value;
    setDraft(value);
  });
  useEffect(() => () => clearTimeout(timer.current), []);

  function apply(next: T) {
    clearTimeout(timer.current);
    // `undefined`: no apply pending (see `hold`).
    timer.current = undefined;
    // The URL stores trimmed text; the draft keeps spaces so "foo " survives while typing.
    const clean = trimmed(next);
    if (same(clean, committed.current)) return;
    committed.current = clean;
    onCommit.current(clean);
  }

  return {
    draft,
    edit(patch: Partial<T>) {
      const next = { ...draft, ...patch };
      setDraft(next);
      clearTimeout(timer.current);
      timer.current = setTimeout(() => apply(next), delay);
    },
    /**
     * Changes a draft without triggering the apply: for fields whose intermediate states mean nothing (dates). An apply
     * still pending from an earlier `edit` keeps its other fields but no longer carries a value of the held ones: it
     * would apply the value this change has just replaced.
     */
    hold(patch: Partial<T>) {
      const next = { ...draft, ...patch };
      setDraft(next);
      if (timer.current === undefined) return;
      const rest = { ...next };
      for (const key of Object.keys(patch) as (keyof T)[]) rest[key] = committed.current[key];
      clearTimeout(timer.current);
      timer.current = setTimeout(() => apply(rest), delay);
    },
    flush: () => apply(draft),
  };
}

/** While `active` holds, the browser warns on closing, reloading or leaving the page. */
export function useBeforeUnload(active: boolean) {
  useEffect(() => {
    if (!active) return;
    const warn = (event: BeforeUnloadEvent) => {
      // Modern browsers show their own text; older ones still need `returnValue` for the dialog.
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [active]);
}

/**
 * When a form that a button opened closes (`open` changes from `true` to `false`), focus returns to that button (`ref`):
 * otherwise keyboard and screen reader users lose their place. On the first render focus stays where it is.
 */
export function useFocusReturn(open: boolean, ref: RefObject<HTMLElement | null>) {
  const wasOpen = useRef(false);
  useEffect(() => {
    if (wasOpen.current && !open) ref.current?.focus();
    wasOpen.current = open;
  }, [open, ref]);
}

/**
 * Focuses the element of `ref` on the first render if `focus` holds (only its value at that moment counts). Replacing one
 * view with another otherwise takes away focus's place: the element it was on is gone, and keyboard and screen reader
 * start at the top of the page.
 */
export function useFocusOnMount(focus: boolean, ref: RefObject<HTMLElement | null>) {
  const wanted = useRef(focus);
  useEffect(() => {
    if (wanted.current) ref.current?.focus();
  }, [ref]);
}

/** From this width (`lg`, 64 rem) the desktop layout applies; below it the phone layout, also in landscape. */
export const WIDE = "(min-width: 64rem)";

/**
 * Does the desktop layout apply (sidebar, two columns)? For what CSS alone cannot change: a different initial state or a
 * different element. Without `matchMedia` (jsdom) desktop applies.
 */
export function useWide() {
  return useSyncExternalStore(
    (notify) => {
      const query = window.matchMedia?.(WIDE);
      query?.addEventListener("change", notify);
      return () => query?.removeEventListener("change", notify);
    },
    () => window.matchMedia?.(WIDE).matches ?? true,
    () => true,
  );
}

/** Calls `onVisible` while the element is in the viewport or up to 24 rem before it. */
export function useLoadMore(onVisible: () => void, enabled: boolean) {
  const ref = useRef<HTMLDivElement>(null);
  const callback = useRef(onVisible);
  callback.current = onVisible;
  useEffect(() => {
    const el = ref.current;
    if (!enabled || !el) return;
    // A new observer reports the state right away: if the page does not fill the screen yet, it keeps loading without
    // anyone having to scroll.
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) callback.current();
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [enabled]);
  return ref;
}

const dayListeners = new Set<() => void>();
let dayTimer: ReturnType<typeof setInterval> | undefined;
const notifyDay = () => {
  for (const listener of dayListeners) listener();
};
/** One timer for all subscribers: a list has hundreds of times. A tab in the background catches up when it is shown. */
function subscribeDay(listener: () => void) {
  if (dayListeners.size === 0) {
    dayTimer = setInterval(notifyDay, 30_000);
    document.addEventListener("visibilitychange", notifyDay);
  }
  dayListeners.add(listener);
  return () => {
    dayListeners.delete(listener);
    if (dayListeners.size > 0) return;
    clearInterval(dayTimer);
    document.removeEventListener("visibilitychange", notifyDay);
  };
}

/**
 * The current calendar day, as a value that only changes at midnight: whoever shows "today" or "yesterday" uses it to
 * re-render then, and not at every tick.
 */
export const useToday = () => useSyncExternalStore(subscribeDay, () => new Date().toDateString());
