import type { Me } from "@quirkfish/kiste-api";

/** How the login is described to a human (also used by `login`). */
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
    projects: describeProjects(me),
  };
}

/** At most this many projects are named individually on the `Projects:` line. */
const LISTED_PROJECTS = 8;

/**
 * The projects with the role in each, in the server's order (by slug). An empty list means "no project", never "all";
 * only `allProjects` says all.
 */
function describeProjects(me: Me): string {
  if (me.allProjects) {
    const roles = new Set(me.projects.map((p) => p.role));
    const [only] = roles;
    return roles.size === 1 ? `all (as ${only})` : "all";
  }
  if (me.projects.length === 0) return "none (no project role)";
  const listed = me.projects.slice(0, LISTED_PROJECTS).map((p) => `${p.slug} (${p.role})`);
  const more = me.projects.length - listed.length;
  return more > 0 ? `${listed.join(", ")}, … and ${more} more` : listed.join(", ");
}
