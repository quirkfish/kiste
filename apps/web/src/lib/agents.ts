import { HANDLE_MAX_LENGTH, slugify } from "@kiste/core";

/** Suggested handle for a name ("Comfy Bot" → `comfy-bot`); empty without a name. Satisfies `HANDLE_PATTERN` and the maximum length. */
export function suggestHandle(name: string): string {
  if (!name.trim()) return "";
  return slugify(name).slice(0, HANDLE_MAX_LENGTH).replace(/-+$/, "");
}
