// Finale (F-26, ADR 0012): was die Ansicht aus der Adresse und den Favoriten eines Sets rechnet, ohne React.
import type { Candidate } from "@kiste/api";

/** So viele Favoriten stehen im Finale höchstens nebeneinander, und so wenige braucht ein Vergleich. */
export const MAX_COMPARED = 4;
export const MIN_COMPARED = 2;

/** Zustand des Finales in der Adresse: `c` sind die Nummern der verglichenen Favoriten, kommagetrennt (`3,11,18`). */
export type FinaleSearch = { c?: string };

/**
 * Kandidatennummern aus der Adresse: `3,11,18`, eine einzelne Zahl (der Router liest `?c=5` als Zahl) oder eine Liste.
 * Ungültiges fällt weg, doppelte zählen einmal; das Ergebnis ist aufsteigend, wie die Kacheln im Raster.
 */
export function parseFinaleNumbers(raw: unknown): number[] {
  const parts = Array.isArray(raw) ? raw : typeof raw === "string" ? raw.split(",") : [raw];
  const numbers = parts.flatMap((part) => {
    const text = typeof part === "string" ? part.trim() : part;
    const n = typeof text === "string" && /^\d+$/.test(text) ? Number(text) : text;
    return typeof n === "number" && Number.isSafeInteger(n) && n > 0 ? [n] : [];
  });
  return [...new Set(numbers)].sort((a, b) => a - b);
}

/**
 * Zustand aus der Adresse, kanonisch (`18,3,3` wird `3,18`). Der Schlüssel steht im Ergebnis, auch als `undefined`: Der
 * Router führt die Adresse mit dem Ergebnis zusammen, nur so überschreibt der Wert `undefined` einen ungültigen Rohwert.
 */
export function parseFinaleSearch(raw: Record<string, unknown>): FinaleSearch {
  const numbers = parseFinaleNumbers(raw.c);
  return { c: numbers.length > 0 ? numbers.join(",") : undefined };
}

/**
 * Die Favoriten eines Sets und die, die das Finale nebeneinander zeigt: die aus der Adresse, soweit sie Favoriten sind
 * (höchstens vier, nach Nummer). Bleiben davon weniger als zwei, gelten die ersten Favoriten; hat das Set weniger als zwei,
 * gibt es nichts zu vergleichen (`shown` ist leer).
 */
export function compared(candidates: readonly Candidate[], numbers: readonly number[]) {
  const favorites = candidates.filter((candidate) => candidate.mark === "favorite");
  const picked = favorites.filter((candidate) => numbers.includes(candidate.number));
  const chosen = picked.length >= MIN_COMPARED ? picked : favorites;
  return {
    favorites,
    shown: favorites.length >= MIN_COMPARED ? chosen.slice(0, MAX_COMPARED) : [],
  };
}

/** Der Wert von `c`, mit dem das Raster das Finale öffnet: die ersten vier Favoriten. */
export const finaleParam = (favorites: readonly Candidate[]) =>
  favorites
    .slice(0, MAX_COMPARED)
    .map((candidate) => candidate.number)
    .join(",");

/**
 * Ein Favorit kommt zum Vergleich dazu oder fällt heraus (die Auswahl bei mehr als vier Favoriten). Zwei bleiben
 * mindestens, vier höchstens; sonst bleibt die Liste, wie sie ist.
 */
export function toggleCompared(shown: readonly number[], number: number): number[] {
  if (shown.includes(number)) {
    return shown.length > MIN_COMPARED ? shown.filter((n) => n !== number) : [...shown];
  }
  return shown.length < MAX_COMPARED ? [...shown, number].sort((a, b) => a - b) : [...shown];
}
