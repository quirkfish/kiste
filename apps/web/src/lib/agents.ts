import { HANDLE_MAX_LENGTH, slugify } from "@kiste/core";

/** Handle-Vorschlag zum Namen („Comfy Bot“ → `comfy-bot`); ohne Namen leer. Erfüllt `HANDLE_PATTERN` und die Höchstlänge. */
export function suggestHandle(name: string): string {
  if (!name.trim()) return "";
  return slugify(name).slice(0, HANDLE_MAX_LENGTH).replace(/-+$/, "");
}
