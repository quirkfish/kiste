// The setup code from a link `/setup#<code>` (ADR 0038). In a module of its own like `invite.ts`: the router splits the
// page from its route, and both have to see the same value.

let remembered = "";

/** Remembers the code from the fragment, in memory only. */
export function rememberSetupCode(hash: string) {
  remembered = hash.replace(/^#/, "").trim();
}

/** The remembered code; empty without a link. */
export const setupCodeFromLink = () => remembered;
