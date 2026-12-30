// The setup code from a link `/setup#<code>` (ADR 0038). In a module of its own like `invite.ts`: the router splits the
// page from its route, and both have to see the same value.
import { useSyncExternalStore } from "react";

let link = { code: "" };
const listeners = new Set<() => void>();

/**
 * The code in whatever someone has at hand: the bare code, the fragment, or the whole link. Chat apps and documents like
 * to replace the hyphens. Otherwise unchanged, because the field also takes the admin token.
 */
export const cleanSetupCode = (value: string) =>
  value
    .trim()
    .replace(/^(.*\/setup)?#/, "")
    .replace(/[\u2010-\u2015\u2212]/g, "-");

/** Remembers the code from the fragment, in memory only. */
export function rememberSetupCode(hash: string) {
  link = { code: cleanSetupCode(hash) };
  for (const listener of listeners) listener();
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

/**
 * The code of the link opened last, empty without one. A new object per link, also while the page is open: a link pasted
 * into a tab that already shows `/setup` changes only the fragment and does not load the page again.
 */
export const useSetupLink = () => useSyncExternalStore(subscribe, () => link);
