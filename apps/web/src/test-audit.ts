// `GET /audit` für den Fake-Server (siehe `test-utils.tsx`), nach dem Vorbild des echten Servers (#208): nur für Admins
// (sonst 403 `admin_required`), Filter nach Projekt (ID oder Slug, unbekannt 404), Akteur (ID oder Handle), Aktion oder
// Präfix `objekt.`, Ziel `typ:id` und Zeitraum, Cursor-Seiten; ungültige Werte ergeben 400 `validation_failed`.
import type { AuditEvent, Project } from "@kiste/api";
import { AUDIT_ACTIONS, AUDIT_TARGET_TYPES, actionsWithPrefix } from "@kiste/core";

const error = (status: number, code: string) =>
  Response.json({ error: { code, message: code } }, { status });

let sequence = 0;

/**
 * Eintrag mit Standardwerten: von `@rainer` per Session, direkt, ohne Projekt und Ziel, einmal. `at` ist ohne Angabe
 * „jetzt“; die ID ist eindeutig.
 */
export function auditEvent(action: string, fields: Partial<AuditEvent> = {}): AuditEvent {
  sequence++;
  return {
    id: `ev-${sequence}`,
    at: new Date().toISOString(),
    action: action as AuditEvent["action"],
    actor: { auth: "session", id: "u1", handle: "rainer", kind: "human", disabled: false },
    via: "direct",
    project: null,
    target: null,
    details: {},
    count: 1,
    lastAt: null,
    requestId: null,
    ...fields,
  };
}

export type AuditData = {
  /** Neueste zuerst, wie der Server sie liefert. */
  events: AuditEvent[];
  projects: Project[];
  me: { isAdmin: boolean };
};

const isInstant = (value: string) =>
  /^\d{4}-\d{2}-\d{2}T[\d:.]+(Z|[+-]\d{2}:\d{2})$/.test(value) && !Number.isNaN(Date.parse(value));

/** `GET /audit`; `undefined` für alle anderen Routen. */
export function auditApi(data: AuditData, route: string, query: URLSearchParams) {
  if (route !== "GET /audit") return undefined;
  if (!data.me.isAdmin) return error(403, "admin_required");
  const param = (name: string) => query.get(name) ?? undefined;

  const action = param("action");
  const actions =
    action === undefined
      ? undefined
      : (AUDIT_ACTIONS as readonly string[]).includes(action)
        ? [action]
        : /^[a-z_]+\.$/.test(action)
          ? actionsWithPrefix(action)
          : [];
  if (actions?.length === 0) return error(400, "validation_failed");

  const target = param("target");
  const at = target?.indexOf(":") ?? -1;
  if (
    target !== undefined &&
    (at <= 0 ||
      at === target.length - 1 ||
      !(AUDIT_TARGET_TYPES as readonly string[]).includes(target.slice(0, at)))
  ) {
    return error(400, "validation_failed");
  }

  const from = param("from");
  const to = param("to");
  if ((from && !isInstant(from)) || (to && !isInstant(to))) return error(400, "validation_failed");
  const limit = Number(param("limit") ?? 50);
  if (!Number.isInteger(limit) || limit < 1 || limit > 200) return error(400, "validation_failed");

  const ref = param("project");
  const project =
    ref === undefined ? undefined : data.projects.find((p) => p.id === ref || p.slug === ref);
  if (ref !== undefined && !project) return error(404, "not_found");
  const actor = param("actor");

  const matching = data.events.filter(
    (e) =>
      (!project || e.project?.id === project.id) &&
      (!actor || e.actor.id === actor || e.actor.handle === actor) &&
      (!actions || actions.includes(e.action)) &&
      (!target || (e.target && `${e.target.type}:${e.target.id}` === target)) &&
      (!from || Date.parse(e.at) >= Date.parse(from)) &&
      (!to || Date.parse(e.at) < Date.parse(to)),
  );
  // Der Cursor ist hier die Anzahl der schon gelieferten Einträge.
  const start = Number(param("cursor") ?? 0);
  return Response.json({
    items: matching.slice(start, start + limit),
    nextCursor: start + limit < matching.length ? String(start + limit) : undefined,
  });
}
