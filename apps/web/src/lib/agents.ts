import { HANDLE_MAX_LENGTH, RESERVED_HANDLES, slugify } from "@kiste/core";

/** What `slugify` returns when nothing of the name is left (e.g. a name in Chinese characters). */
const NOTHING_LEFT = slugify("");

/**
 * Suggested username (handle) for a name ("Comfy Bot" → `comfy-bot`). Empty when there is nothing sensible to suggest:
 * no name, no Latin letter or digit in it, or a reserved one the server would refuse ("Admin"). Otherwise it satisfies
 * `HANDLE_PATTERN` and the maximum length.
 */
export function suggestHandle(name: string): string {
  const handle = slugify(name).slice(0, HANDLE_MAX_LENGTH).replace(/-+$/, "");
  const empty = handle === NOTHING_LEFT && !name.toLowerCase().includes(NOTHING_LEFT);
  return empty || RESERVED_HANDLES.includes(handle) ? "" : handle;
}
