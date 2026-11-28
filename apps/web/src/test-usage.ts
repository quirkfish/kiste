// Verbraucher und Verlauf „im Spiel“ im Fake-Server (siehe `test-utils.tsx`, ADR 0026): `GET /assets/{id}/usage` aus den
// Zeilen des Tests, `GET /projects/{project}/consumers` und `DELETE /projects/{project}/consumers/{consumer}` wie der Server
// (Abmelden nur für Projekt-Admins und globale Admins, sonst 403 `insufficient_role`; ein Verbraucher ohne offene Zeile 404).
// Abmelden schließt die offenen Zeilen dieses Verbrauchers in `usage` und nimmt ihn aus der Liste.
import type { components, Project, ProjectRole } from "@kiste/api";

export type UsageRow = components["schemas"]["UsageList"]["items"][number];
export type Consumer = components["schemas"]["UsageConsumerList"]["items"][number];

export type UsageData = {
  /** Zeilen „im Spiel“ je Asset-ID, offene zuerst; der Fake liest und ändert sie direkt. */
  usage: Record<string, UsageRow[]>;
  /** Verbraucher je Projekt-Slug, nach Name; der Fake liest und ändert sie direkt. */
  consumers: Record<string, Consumer[]>;
  projects: Project[];
  me: { isAdmin: boolean };
  roleIn: (project: Project) => ProjectRole;
};

const NOW = "2026-01-01T00:00:00.000Z";

const error = (status: number, code: string) =>
  Response.json({ error: { code, message: code } }, { status });

/** Eine Zeile „im Spiel“ mit Standardwerten: Version 1, Verbraucher `default`, offen seit `NOW`. */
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

/** Ein Verbraucher mit Standardwerten: eine Datei im Spiel seit `NOW`. */
export function consumer(name: string, fields: Partial<Consumer> = {}): Consumer {
  return { consumer: name, files: 1, since: NOW, ...fields };
}

/** Die Routen der Verbraucher und des Verlaufs; `undefined` für alle anderen. */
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
