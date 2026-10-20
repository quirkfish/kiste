import { HANDLE_MAX_LENGTH, slugify } from "@kiste/core";

/** Handle-Vorschlag zum Namen („Comfy Bot“ → `comfy-bot`); ohne Namen leer. Erfüllt `HANDLE_PATTERN` und die Höchstlänge. */
export function suggestHandle(name: string): string {
  if (!name.trim()) return "";
  return slugify(name).slice(0, HANDLE_MAX_LENGTH).replace(/-+$/, "");
}

/** So kurz darf die letzte Nutzung eines Tokens zurückliegen, damit die Seitenleiste den Agenten als „aktiv“ zeigt (F-73). */
export const ACTIVE_WITHIN_MS = 10 * 60_000;

/** Hat der Agent zuletzt vor kurzem ein Token benutzt? Ohne Nutzung (`null`) war er nie aktiv. */
export const isRecentlyActive = (lastActiveAt: string | null | undefined, now = Date.now()) =>
  !!lastActiveAt && now - Date.parse(lastActiveAt) < ACTIVE_WITHIN_MS;
