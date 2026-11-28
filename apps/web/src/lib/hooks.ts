import { type RefObject, useEffect, useRef, useState, useSyncExternalStore } from "react";

/** Wert, der dem Eingabewert erst folgt, wenn er `delay` ms ruhig war. */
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
 * Texteingaben, deren Werte in der Adresse stehen: Die Entwürfe gehören den Feldern, übernommen werden
 * sie gemeinsam (so überschreibt kein Feld die Änderung eines anderen) nach `delay` ms Ruhe oder sofort
 * per `flush` (Enter, Verlassen eines Feldes). Mit `hold` geänderte Entwürfe warten auf `flush` (oder auf das nächste `edit`). Ändern sich die Werte von außen (Zurück-Taste, Link),
 * ersetzen sie die Entwürfe und verwerfen eine noch ausstehende Übernahme.
 */
export function useDraft<T extends Texts>(value: T, commit: (value: T) => void, delay = 300) {
  const [draft, setDraft] = useState(value);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  // Zuletzt selbst übernommene Werte: ihr Echo aus der Adresse darf neue Eingaben nicht überschreiben.
  const committed = useRef(value);
  const onCommit = useRef(commit);
  onCommit.current = commit;

  useEffect(() => {
    if (same(value, committed.current)) return;
    clearTimeout(timer.current);
    committed.current = value;
    setDraft(value);
  });
  useEffect(() => () => clearTimeout(timer.current), []);

  function apply(next: T) {
    clearTimeout(timer.current);
    // Die Adresse speichert getrimmten Text; der Entwurf behält Leerzeichen, damit „foo “ beim Tippen bleibt.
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
    /** Entwurf ändern, ohne die Übernahme anzustoßen: für Felder, deren Zwischenstände nichts bedeuten (Datum). */
    hold(patch: Partial<T>) {
      setDraft({ ...draft, ...patch });
    },
    flush: () => apply(draft),
  };
}

/** Solange `active` gilt, warnt der Browser beim Schließen, Neuladen oder Verlassen der Seite. */
export function useBeforeUnload(active: boolean) {
  useEffect(() => {
    if (!active) return;
    const warn = (event: BeforeUnloadEvent) => {
      // Moderne Browser zeigen ihren eigenen Text; `returnValue` brauchen noch ältere für den Dialog.
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [active]);
}

/**
 * Geht ein Formular zu (`open` wechselt von `true` zu `false`), das eine Schaltfläche geöffnet hat, kehrt der Fokus
 * zu ihr zurück (`ref`): Tastatur und Screenreader verlieren sonst ihren Platz. Beim ersten Rendern bleibt der
 * Fokus, wo er ist.
 */
export function useFocusReturn(open: boolean, ref: RefObject<HTMLElement | null>) {
  const wasOpen = useRef(false);
  useEffect(() => {
    if (wasOpen.current && !open) ref.current?.focus();
    wasOpen.current = open;
  }, [open, ref]);
}

/**
 * Setzt den Fokus beim ersten Rendern auf das Element von `ref`, wenn `focus` gilt (nur der Wert dabei zählt). Wer eine
 * Ansicht durch eine andere ersetzt, nimmt dem Fokus sonst seinen Platz: Das Element, auf dem er lag, ist weg, und
 * die Tastatur und der Screenreader beginnen am Seitenanfang.
 */
export function useFocusOnMount(focus: boolean, ref: RefObject<HTMLElement | null>) {
  const wanted = useRef(focus);
  useEffect(() => {
    if (wanted.current) ref.current?.focus();
  }, [ref]);
}

/** Ab dieser Breite (`lg`, 64 rem) gilt die Fassung für den Rechner; darunter die für das Handy, auch quer gehalten. */
export const WIDE = "(min-width: 64rem)";

/**
 * Gilt die Fassung für den Rechner (Seitenleiste, zwei Spalten)? Für das, was sich nicht allein mit CSS ändern lässt: ein
 * anderer Anfangszustand oder ein anderes Element. Ohne `matchMedia` (jsdom) gilt der Rechner.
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

/** Ruft `onVisible` auf, solange das Element im sichtbaren Bereich oder bis 24 rem davor liegt. */
export function useLoadMore(onVisible: () => void, enabled: boolean) {
  const ref = useRef<HTMLDivElement>(null);
  const callback = useRef(onVisible);
  callback.current = onVisible;
  useEffect(() => {
    const el = ref.current;
    if (!enabled || !el) return;
    // Ein neuer Beobachter meldet den Stand sofort: Füllt die Seite den Bildschirm noch nicht, lädt
    // sie weiter, ohne dass jemand scrollen muss.
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) callback.current();
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [enabled]);
  return ref;
}
