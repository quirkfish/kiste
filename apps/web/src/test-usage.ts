// Consumers and the "in game" history in the fake server (see `test-utils.tsx`, ADR 0026): `GET /assets/{id}/usage` from
// the test's rows, `GET /projects/{project}/consumers` and `DELETE /projects/{project}/consumers/{consumer}` like the server
// (unregistering only for project admins and global admins, otherwise 403 `insufficient_role`; a consumer without an open
// row is 404). Unregistering closes that consumer's open rows in `usage` and removes it from the list.
import type { components, Project, ProjectRole } from "@quirkfish/kiste-api";

export type UsageRow = components["schemas"]["UsageList"]["items"][number];
export type Consumer = components["schemas"]["UsageConsumerList"]["items"][number];

export type UsageData = {
  /** "In game" rows per asset ID, open ones first; the fake reads and changes them directly. */
  usage: Record<string, UsageRow[]>;
  /** Consumers per project slug, by name; the fake reads and changes them directly. */
  consumers: Record<string, Consumer[]>;
  projects: Project[];
  me: { isAdmin: boolean };
  roleIn: (project: Project) => ProjectRole;
};

const NOW = "2026-01-01T00:00:00.000Z";

const error = (status: number, code: string) =>
  Response.json({ error: { code, message: code } }, { status });

/** An "in game" row with defaults: version 1, consumer `default`, open since `NOW`. */
export function usageRow(path: string, fields: Partial<UsageRow> = {}): UsageRow {
  return {
    consumer: "default",
    version: 1,
    path,
    modified: false,
    since: NOW,
    until: null,
    ...fields,
  };
}

/** A consumer with defaults: one file in game since `NOW`. */
export function consumer(name: string, fields: Partial<Consumer> = {}): Consumer {
  return { consumer: name, files: 1, since: NOW, ...fields };
}

/** The routes for consumers and the history; `undefined` for all others. */
export function usageApi(data: UsageData, route: string) {
  const history = route.match(/^GET \/assets\/([^/]+)\/usage$/);
  if (history) {
    return Response.json({ items: data.usage[String(history[1])] ?? [], syncedAt: NOW });
  }
  const match = route.match(/^(GET|DELETE) \/projects\/([^/]+)\/consumers(?:\/([^/]+))?$/);
  if (!match) return undefined;
  const [, method, ref, name] = match;
  const project = data.projects.find((p) => p.slug === ref || p.id === ref);
  if (!project) return error(404, "not_found");
  const list = data.consumers[project.slug] ?? [];
  if (method === "GET" && name === undefined) return Response.json({ items: list });
  if (method !== "DELETE" || name === undefined) return undefined;
  if (!data.me.isAdmin && data.roleIn(project) !== "project_admin") {
    return error(403, "insufficient_role");
  }
  const consumerName = decodeURIComponent(name);
  if (!list.some((c) => c.consumer === consumerName)) return error(404, "not_found");
  data.consumers[project.slug] = list.filter((c) => c.consumer !== consumerName);
  for (const rows of Object.values(data.usage)) {
    for (const row of rows) {
      if (row.consumer === consumerName && row.until === null) row.until = NOW;
    }
  }
  return new Response(null, { status: 204 });
}
