import type { Me } from "@kiste/api";

/** Wie die Anmeldung dem Menschen beschrieben wird (auch von `login` genutzt). */
export function describeMe(me: Me): {
  who: string;
  auth: string;
  scopes: string;
  projects: string;
} {
  const who = me.user ? `${me.user.name} (@${me.user.handle})` : "none (admin token)";
  const auth =
    me.auth === "token" && me.token
      ? `API token "${me.token.name}" (${me.token.prefix}…)${me.token.expiresAt ? `, expires ${me.token.expiresAt}` : ""}`
      : me.auth === "admin"
        ? "admin token"
        : "session";
  return {
    who,
    auth,
    scopes: me.scopes.join(", "),
    // Eine leere Liste heißt „kein Projekt“, nie „alle“; alle sagt nur `allProjects`.
    projects: me.allProjects
      ? "all"
      : me.projects.length === 0
        ? "none"
        : `restricted to ${me.projects.length}`,
  };
}
