// Gemeinsame Helfer der Oberflächen-Tests: Fake-Server für fetch und Rendern der App ab einer Adresse.
import "./i18n";
import { createHash, type Hash } from "node:crypto";
import type {
  Agent,
  ApiToken,
  AssetRun,
  AuditEvent,
  Comment,
  Invitation,
  Me,
  Member,
  Project,
  ProjectRole,
  RenditionList,
  SearchHit,
  ShareLink,
  StatusChange,
  UserRef,
  Version,
} from "@kiste/api";
import { type QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, RouterProvider } from "@tanstack/react-router";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { vi } from "vitest";
import { heldActions } from "@/components/sets/held";
import type { Origin } from "@/lib/origin";
import { createAppRouter } from "./router";
import {
  account,
  accountAdminApi,
  accountsApi,
  type FakeAccount,
  type FakeLink,
  invitationAdminApi,
} from "./test-accounts";
import { auditApi } from "./test-audit";
import { candidatesApi, type FakeChoices } from "./test-candidates";
import { castApi, type FakeCast } from "./test-cast";
import { commentsApi } from "./test-comments";
import { type FakeShared, guestApi } from "./test-guest";
import { guestLinksApi } from "./test-guest-links";
import { type InboxState, inboxApi } from "./test-inbox";
import { membersApi } from "./test-members";
import { type ElsewhereChange, statusApi } from "./test-status";
import { type TokenData, tokensApi } from "./test-tokens";
import { type Consumer, type UsageRow, usageApi } from "./test-usage";

export type { FakeAccount, FakeLink } from "./test-accounts";
export { account, invitation } from "./test-accounts";
export { auditEvent } from "./test-audit";
export { candidate, type FakeChoices, THUMB } from "./test-candidates";
export { castEntry, type FakeCast } from "./test-cast";
export { CONFLICT_MESSAGE, comment } from "./test-comments";
export type { FakeShared } from "./test-guest";
export { sharedAsset } from "./test-guest";
export { guestTokenOf, LINK_CREATOR, shareLink } from "./test-guest-links";
export { inboxEntry } from "./test-inbox";
export { human, member } from "./test-members";
export { statusChange } from "./test-status";
export { agent, apiToken, secretOf } from "./test-tokens";
export { consumer, usageRow } from "./test-usage";

export const ME = { id: "u1", handle: "rainer", name: "Rainer", kind: "human", isAdmin: true };
export const PASSWORD = "richtiges-passwort";

export type FakeState = {
  loggedIn: boolean;
  setupRequired?: boolean;
  /**
   * Projekte; `role` ist die Rolle der Person darin (Vorgabe `editor`, globale Admins bekommen wie beim Server
   * `project_admin`). Die Rolle liest der Fake bei jeder Anfrage neu: Ändert ein Test sie hier, ist das ein Rollenwechsel
   * durch einen Admin, den der Server ab der nächsten Anfrage kennt.
   */
  projects?: Project[];
  /** Assets für `GET /search`, neueste zuerst; der Fake filtert und blättert wie der Server, nur einfacher. */
  assets?: SearchHit[];
  /**
   * Versionen je Asset-ID, älteste zuerst (`GET /assets/{id}/versions`). Bei einem Kandidaten-Set (ein Asset mit
   * `kind: "candidate_set"` in `assets`) sind es seine Kandidaten (`candidate()`); die Routen der Sets lesen sie hier.
   */
  versions?: Record<string, Version[]>;
  /** Renditions je `<Asset-ID>/<Versionsnummer>`; ohne Eintrag antwortet der Fake mit `none` und keiner Rendition. */
  renditions?: Record<string, RenditionList>;
  /**
   * Läufe je Asset-ID (`GET /assets/{id}/runs`, ADR 0021), in der Reihenfolge des Servers; ohne Eintrag keine. Der Fake
   * liest sie bei jeder Anfrage neu, ohne Kopie: Ändert ein Test sie, ist das ab der nächsten Anfrage der Stand.
   */
  runs?: Record<string, AssetRun[]>;
  /** Kommentare aller Assets, älteste zuerst (`GET /assets/{id}/comments` und die Änderungen daran, wie der Server). */
  comments?: Comment[];
  /** Statuswechsel aller Assets, älteste zuerst (`GET /assets/{id}/status-history`; der Fake führt sie bei Änderungen fort). */
  statusChanges?: StatusChange[];
  /**
   * Statuswechsel, die jemand anderes unmittelbar vor der nächsten Statusänderung an einer Version vornimmt (Schlüssel
   * `<Asset-ID>/<Versionsnummer>`), je einmal: Die Ansicht des Tests ist dann veraltet wie ein zweiter offener Browser.
   */
  decidedElsewhere?: Record<string, ElsewhereChange>;
  /**
   * `GET /inbox` und `GET /inbox/counts` (die Listen des Starts): die Einträge je Liste, neueste Änderung zuerst. Der
   * Fake liest sie bei
   * jeder Anfrage neu, ein Test kann sie also ändern, als hätte ein Agent etwas geliefert (siehe `inboxApi`).
   */
  inbox?: InboxState;
  /**
   * Die Besetzung je Projekt-Slug (`GET /projects/{project}/cast`, ADR 0025): die Einträge in der Reihenfolge des Servers und
   * der letzte Abgleich. Ohne Eintrag ist sie leer und ohne Abgleich. Der Fake liest sie bei jeder Anfrage neu.
   */
  cast?: Record<string, FakeCast>;
  /** Benutzer für `GET /users` (@-Vervollständigung, die Agenten der Seitenleiste mit `lastActiveAt`). */
  users?: (UserRef & { lastActiveAt?: string | null })[];
  /**
   * Mitglieder je Projekt-Slug (`/projects/{project}/members…`, ab Projekt-Admin). Hinzufügen lassen sich nur Benutzer aus
   * `users`. Der Fake liest sie bei jeder Anfrage neu und ersetzt sie bei Änderungen (ein Test kann sie also ändern, als
   * hätte ein anderer Admin etwas getan). Ändert eine Anfrage die eigene Zeile, folgt die Rolle in `projects` (Entfernen
   * nimmt das Projekt heraus).
   */
  members?: Record<string, Member[]>;
  /**
   * Zeilen „im Spiel“ je Asset-ID (`GET /assets/{id}/usage`, ADR 0026), offene zuerst. Der Fake liest und ändert sie direkt:
   * Abmelden eines Verbrauchers schließt seine offenen Zeilen.
   */
  usage?: Record<string, UsageRow[]>;
  /** Verbraucher je Projekt-Slug (`/projects/{project}/consumers…`, ADR 0026), nach Name; der Fake liest und ändert sie direkt. */
  consumers?: Record<string, Consumer[]>;
  /** Einträge des Audit-Logs für `GET /audit` (nur für Admins, wie beim Server), neueste zuerst; der Fake liest sie je Anfrage neu. */
  audit?: AuditEvent[];
  /** Agenten für `GET /agents` (nur für Admins, wie beim Server). */
  agents?: Agent[];
  /**
   * Konto-Links (Einladung, Passwort-Reset) je Klartext-Token für `POST /account-links/lookup|redeem` (öffentlich). Der
   * Fake liest und ändert sie direkt (das Einlösen setzt `state: "used"`), ein Test legt sie also je Test neu an. Das
   * Einlösen meldet den Fake als das neue bzw. zurückgesetzte Konto an (`loggedIn`, `me`).
   */
  links?: Record<string, FakeLink>;
  /**
   * Konten der Menschen für `/accounts…` (nur für Admins, wie beim Server), ohne Angabe nur die angemeldete Person. Der
   * Fake liest und ändert sie direkt (ein Test kann also prüfen, was geändert wurde, oder etwas ändern, als hätte es ein
   * anderer Admin getan). Ändert eine Anfrage das eigene Konto (`PATCH /auth/me`, eigenes Admin-Recht), folgt `me`.
   */
  accounts?: FakeAccount[];
  /**
   * Einladungen für `/invitations…` (nur für Admins), neueste zuerst. Der Fake liest und ändert sie direkt: Ausstellen
   * stellt eine vorn an, Widerrufen und Einlösen ändern den Status.
   */
  invitations?: Invitation[];
  /**
   * Gast-Links je Asset-ID (`/share-links…`, `GET /assets/{id}/share-links`, ab Bearbeiter), neueste zuerst. Der Fake liest
   * und ändert sie direkt: Anlegen stellt einen vorn an, Widerrufen setzt `state: "revoked"`.
   */
  guestLinks?: Record<string, ShareLink[]>;
  /** `KISTE_PUBLIC_URL` des Fakes, Anfang der ausgestellten Konto- und Gast-Links; Vorgabe `https://kiste.example`. */
  publicUrl?: string;
  /**
   * Gast-Links je Klartext-Token für die öffentlichen Routen `GET /shared/{token}…` (ohne Anmeldung). Der Fake liest sie
   * bei jeder Anfrage neu, ohne Kopie: Entfernt ein Test einen Eintrag, ist der Link ab der nächsten Anfrage widerrufen.
   */
  shared?: Record<string, FakeShared>;
  /** Eigene API-Tokens der angemeldeten Person (`GET /tokens`), neueste zuerst. */
  tokens?: ApiToken[];
  /** API-Tokens je Agenten-ID (`GET /agents/{id}/tokens`), neueste zuerst. */
  agentTokens?: Record<string, ApiToken[]>;
  /**
   * Abweichungen des angemeldeten Benutzers von `ME`, z. B. `{ isAdmin: false }`. Der Fake liest sie bei jeder Anfrage
   * neu: Ändert ein Test `isAdmin`, ist die Person ab der nächsten Anfrage herabgestuft.
   */
  me?: Partial<typeof ME>;
  /** Routen (`POST /assets/a1/archive`), die mit 403 und diesem Code antworten; der Fake liest sie bei jeder Anfrage neu. */
  denied?: Record<string, string>;
  /** Routen (`POST /accounts/u-anna/disable`), die mit 409 und diesem Code antworten; der Fake liest sie bei jeder Anfrage neu. */
  conflicts?: Record<string, string>;
  /** Routen (`GET /projects`), die mit 500 antworten, solange sie in der Liste stehen. */
  failing?: string[];
  /** Routen, bei denen der Server nicht erreichbar ist (`fetch` wirft einen `TypeError`), solange sie in der Liste stehen. */
  offline?: string[];
  /** Admin-Token der Einrichtung: `POST /setup` mit einem anderen antwortet mit 401. Ohne Angabe gilt jedes. */
  adminToken?: string;
  /** `GET /projects` antwortet erst, wenn dieses Promise erfüllt ist (für den Ladezustand). */
  projectsBlocked?: Promise<void>;
  /** Routen (`GET /inbox`), die erst antworten, wenn ihr Promise erfüllt ist; der Fake liest sie bei jeder Anfrage neu. */
  blocked?: Record<string, Promise<void>>;
  /** Das Anlegen von Tokens (`POST /tokens`, `POST /agents/{id}/tokens`) antwortet erst, wenn dieses Promise erfüllt ist (für die laufende Anfrage). */
  tokensBlocked?: Promise<void>;
  /** Uploads (`PUT /blobs`, `PATCH /uploads/…`) warten auf dieses Promise; ein Abbruch beendet das Warten. */
  uploadsBlocked?: Promise<void>;
  /**
   * Favorit, Wahl, Ziel (Asset-ID in `assets`) und Entscheidung je Set (ID), wie `GET /candidate-sets/{id}` sie liefert
   * (ADR 0020); ohne Eintrag hat das Set nichts davon. `PUT /candidate-sets/{id}/decision` ändert sie.
   */
  choices?: Record<string, Partial<FakeChoices>>;
  /** Die direkten Vorgänger je Set (ID), die `derivedFrom` des Sets nennt: die Herkunftskette zwischen Läufen. */
  derivedFrom?: Record<string, Origin[]>;
  /**
   * Greift in einzelne Anfragen ein (der Fake liest es bei jeder Anfrage neu): `fail` antwortet mit 500, ohne etwas zu tun,
   * `offline` wirft einen Netzfehler, ohne etwas zu tun, `lost` führt die Anfrage aus und wirft dann: Die Antwort ging
   * verloren. `nth` zählt die Anfragen dieser Route ab 1.
   */
  intercept?: (call: {
    route: string;
    body?: Record<string, unknown>;
    nth: number;
  }) => "fail" | "offline" | "lost" | undefined;
};
export type Call = {
  route: string;
  body?: Record<string, unknown>;
  headers: Headers;
  query: URLSearchParams;
  /** Die Anfrage darf die Seite überleben (`fetch` mit `keepalive`, beim Verlassen der Seite). */
  keepalive: boolean;
};

const NOW = "2026-01-01T00:00:00.000Z";

export function project(slug: string, fields: Partial<Project> = {}): Project {
  return {
    id: `id-${slug}`,
    slug,
    name: slug,
    description: "",
    color: "amber",
    archivedAt: null,
    createdAt: NOW,
    updatedAt: NOW,
    // Bearbeiter: volle Inhaltsrechte; Moderation und Verwaltung brauchen `project_admin` ausdrücklich.
    role: "editor",
    ...fields,
  };
}

/** Asset-Treffer mit Standardwerten; `id` und `slug` folgen aus Projekt und Name. */
export function hit(projectSlug: string, name: string, fields: Partial<SearchHit> = {}): SearchHit {
  const slug = name.toLowerCase().replace(/\W+/g, "-");
  return {
    id: `a-${projectSlug}-${slug}`,
    ref: `${projectSlug}/${slug}`,
    projectId: `id-${projectSlug}`,
    projectSlug,
    slug,
    name,
    description: "",
    kind: "asset",
    type: "image",
    typeAuto: true,
    tags: [],
    status: "draft",
    currentVersion: 1,
    openComments: 0,
    usage: { state: "never", versions: [], modified: false },
    deletedAt: null,
    deletionSuggestion: null,
    needed: null,
    archivedAt: null,
    createdAt: NOW,
    updatedAt: NOW,
    url: `http://localhost:3000/p/${projectSlug}/a/${slug}`,
    thumbnailSha256: null,
    creator: null,
    counts: null,
    pick: null,
    decision: null,
    ...fields,
  };
}

/** Version mit Standardwerten: eine Hauptdatei `hull.png`; `id` folgt aus Asset und Nummer. */
export function version(assetId: string, number: number, fields: Partial<Version> = {}): Version {
  return {
    id: `${assetId}-v${number}`,
    assetId,
    number,
    note: "",
    status: "draft",
    metadata: {},
    provenance: {},
    createdBy: null,
    creator: null,
    createdAt: NOW,
    files: [
      { path: "hull.png", sha256: "f".repeat(64), role: "main", size: 2048, mime: "image/png" },
    ],
    ...fields,
  };
}

const error = (status: number, code: string) =>
  Response.json({ error: { code, message: code } }, { status });

/** Die Rolle der Person im Projekt, wie der Server sie liefert: globale Admins sind überall Projekt-Admin. */
const roleIn = (p: Project, me: { isAdmin: boolean }): ProjectRole =>
  me.isAdmin ? "project_admin" : p.role;

/**
 * Projekt-Endpunkte wie der echte Server: nach Name sortiert, Slug eindeutig, 404/409 im API-Format, `role` aus Sicht
 * der angemeldeten Person.
 */
function projectsApi(
  projects: Project[],
  me: { isAdmin: boolean },
  route: string,
  body?: Record<string, string>,
) {
  const [method, path = ""] = route.split(" ");
  const match = path.match(/^\/projects(?:\/([^/]+)(?:\/(archive|unarchive))?)?$/);
  if (!match) return undefined;
  const [, ref, action] = match;
  const dto = (p: Project, init?: ResponseInit) =>
    Response.json({ ...p, role: roleIn(p, me) }, init);

  if (!ref) {
    if (method === "GET") {
      return Response.json({
        items: [...projects]
          .sort((a, b) => a.name.localeCompare(b.name))
          .map((p) => ({ ...p, role: roleIn(p, me) })),
      });
    }
    if (method === "POST") {
      if (projects.some((p) => p.slug === body?.slug)) return error(409, "conflict");
      const created = project(body?.slug ?? "", body);
      projects.push(created);
      return dto(created, { status: 201 });
    }
    return undefined;
  }

  const found = projects.find((p) => p.id === ref || p.slug === ref);
  if (!found) return error(404, "not_found");
  if (method === "GET" && !action) return dto(found);
  if (method === "PATCH" && !action) {
    Object.assign(found, body);
    return dto(found);
  }
  if (method === "POST" && action) {
    found.archivedAt = action === "archive" ? NOW : null;
    return dto(found);
  }
  return undefined;
}

/**
 * Asset-Endpunkte wie der echte Server: Asset per Adresse, Ändern, Archivieren, Verschieben, Tags, Versionen
 * (alle und einzeln) und „als aktuell markieren“ (mit dem Thumbnail der Version in der Liste).
 */
function assetsApi(
  state: Pick<FakeState, "versions" | "renditions" | "runs">,
  assets: SearchHit[],
  projects: Project[],
  route: string,
  body: Record<string, unknown> | undefined,
  query: URLSearchParams,
) {
  const [method, path = ""] = route.split(" ");
  if (method === "GET" && path === "/assets/by-ref") {
    const found = assets.find((a) => a.ref === query.get("ref"));
    return found ? Response.json(found) : error(404, "not_found");
  }
  const match = path.match(/^\/assets\/([^/]+)\/(.+)$/) ?? path.match(/^\/assets\/([^/]+)()$/);
  if (!match) return undefined;
  const [, id, rest = ""] = match;
  const asset = assets.find((a) => a.id === id);
  if (!asset) return error(404, "not_found");
  const versions = state.versions?.[asset.id] ?? [];
  const call = `${method} ${rest}`;

  if (call === "PATCH ") {
    Object.assign(asset, body);
    return Response.json(asset);
  }
  if (call === "POST archive" || call === "POST unarchive") {
    asset.archivedAt = rest === "archive" ? NOW : null;
    return Response.json(asset);
  }
  // Papierkorb und Löschvorschlag (ADR 0024).
  if (call === "POST trash" || call === "POST restore") {
    const trashed = rest === "trash";
    Object.assign(asset, {
      deletedAt: trashed ? NOW : null,
      archivedAt: trashed ? NOW : null,
      ...(trashed ? { deletionSuggestion: null } : {}),
    });
    return Response.json(asset);
  }
  if (call === "DELETE deletion-suggestion") {
    asset.deletionSuggestion = null;
    return Response.json(asset);
  }
  if (call === "POST move") {
    const target = projects.find((p) => p.slug === body?.project || p.id === body?.project);
    if (!target) return error(404, "not_found");
    // Wie der Server: Ist der Slug im Zielprojekt vergeben, bekommt das Asset einen freien.
    let slug = asset.slug;
    for (
      let i = 2;
      assets.some((a) => a !== asset && a.projectId === target.id && a.slug === slug);
      i++
    ) {
      slug = `${asset.slug}-${i}`;
    }
    Object.assign(asset, { projectId: target.id, projectSlug: target.slug, slug });
    asset.ref = `${target.slug}/${slug}`;
    return Response.json(asset);
  }
  if (call === "PUT tags") {
    const tags = (body?.tags ?? []) as string[];
    asset.tags = [...new Set(tags.map((tag) => tag.trim().toLowerCase()))].sort();
    return Response.json(asset);
  }
  if (call === "GET versions") return Response.json({ items: versions });
  if (call === "GET runs") return Response.json({ items: state.runs?.[asset.id] ?? [] });

  const number = rest.match(/^versions\/(\d+)(?:\/(make-current|renditions))?$/);
  const found = versions.find((v) => v.number === Number(number?.[1]));
  if (!number) return undefined;
  if (!found) return error(404, "not_found");
  if (method === "GET" && !number[2]) return Response.json(found);
  if (method === "PATCH" && !number[2]) {
    // Wie der Server: `spritesheet` und `model` setzen (bzw. entfernen mit `null`) nur `metadata.spritesheet` bzw.
    // `metadata.model`.
    const { spritesheet, model, ...patch } = body ?? {};
    Object.assign(found, patch);
    for (const [key, value] of Object.entries({ spritesheet, model })) {
      if (value === undefined) continue;
      const { [key]: _, ...metadata } = found.metadata;
      found.metadata = value === null ? metadata : { ...metadata, [key]: value };
    }
    return Response.json(found);
  }
  const renditions = state.renditions?.[`${asset.id}/${found.number}`];
  if (method === "GET" && number[2] === "renditions") {
    return Response.json(renditions ?? { status: "none", items: [] });
  }
  if (method === "POST" && number[2] === "make-current") {
    asset.currentVersion = found.number;
    asset.status = found.status;
    asset.thumbnailSha256 = renditions?.items.find((r) => r.kind === "thumb-256")?.sha256 ?? null;
    return Response.json(asset);
  }
  return undefined;
}

/** Rang des Status bei „Freigegebene zuerst“: Sets zählen wie Entwürfe, verworfene stehen am Ende (wie der Server). */
const STATUS_RANK: Record<string, number> = { approved: 0, review: 1, draft: 2, rejected: 3 };

/**
 * `GET /search` und `GET /tags`: Filter wie beim Server, der Suchbegriff trifft Name, Beschreibung und Tags (jedes Wort,
 * mit `match=any` genügt eines; dann stehen Treffer mit mehr Wörtern zuerst); Sortierung nach Name, letzter Aktivität
 * und „Freigegebene zuerst“, sonst in der Reihenfolge von `assets`.
 */
function searchApi(assets: SearchHit[], route: string, query: URLSearchParams) {
  const param = (name: string) => query.get(name) ?? undefined;
  if (route === "GET /tags") {
    const counts = new Map<string, number>();
    for (const tag of assets.flatMap((a) => a.tags)) counts.set(tag, (counts.get(tag) ?? 0) + 1);
    const prefix = param("prefix") ?? "";
    const items = [...counts]
      .filter(([name]) => name.startsWith(prefix))
      .map(([name, count]) => ({ name, count }));
    return Response.json({ items });
  }
  if (route !== "GET /search") return undefined;

  const tag = param("tag");
  const words = (param("q") ?? "").toLowerCase().split(/\s+/).filter(Boolean);
  const wordsOf = (a: SearchHit) => {
    const text = [a.name, a.description, ...a.tags].join(" ").toLowerCase();
    return words.filter((word) => text.includes(word)).length;
  };
  const project = param("project");
  const kind = param("kind") ?? "asset";
  const matching = assets.filter(
    (a) =>
      (!project || a.projectSlug === project || a.projectId === project) &&
      // Wie der Server: Ohne `kind` nur Assets, mit `candidate_set` nur Sets, mit `any` beide.
      (kind === "any" || a.kind === kind) &&
      (!param("type") || a.type === param("type")) &&
      // Wie der Server: Bei Sets ohne Wirkung (ADR 0006), bei `kind=any` schließt der Status die Sets aus.
      (!param("status") ||
        (a.kind === "candidate_set" ? kind === "candidate_set" : a.status === param("status"))) &&
      (!tag || a.tags.some((t) => t === tag || t.startsWith(`${tag}/`))) &&
      (!param("openComments") || a.openComments > 0 === (param("openComments") === "true")) &&
      (words.length === 0 ||
        (param("match") === "any" ? wordsOf(a) > 0 : wordsOf(a) === words.length)) &&
      (param("archive") === "all" || !a.archivedAt),
  );
  const rank = (a: SearchHit) =>
    STATUS_RANK[a.kind === "asset" ? (a.status ?? "draft") : "draft"] ?? 2;
  if (param("sort") === "name") matching.sort((a, b) => a.name.localeCompare(b.name));
  if (param("sort") === "updated") matching.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  // Mehr getroffene Wörter zuerst, bei „Freigegebene zuerst“ nach dem Rang des Status (stabil: sonst die Reihenfolge der Liste).
  if (param("sort") === "relevance") matching.sort((a, b) => wordsOf(b) - wordsOf(a));
  if (param("sort") === "approved") {
    matching.sort((a, b) => rank(a) - rank(b) || wordsOf(b) - wordsOf(a));
  }
  // Der Cursor ist hier die Anzahl der schon gelieferten Treffer.
  const start = Number(param("cursor") ?? 0);
  const limit = Number(param("limit") ?? 50);
  return Response.json({
    items: matching.slice(start, start + limit),
    nextCursor: start + limit < matching.length ? String(start + limit) : undefined,
  });
}

/** Dateien des Fake-Servers: fertige Blobs und angefangene tus-Uploads. */
type FakeStorage = {
  blobs: Map<string, { size: number; mime: string }>;
  tus: Map<string, { length: number; offset: number; mime: string; hash: Hash }>;
};

/** Wartet auf `gate`; bricht der Aufrufer ab (`signal`), endet das Warten wie bei `fetch` mit einem Abbruchfehler. */
function waitFor(gate: Promise<void> | undefined, signal: AbortSignal) {
  if (!gate) return Promise.resolve();
  return new Promise<void>((resolve, reject) => {
    const abort = () => reject(signal.reason);
    if (signal.aborted) return abort();
    signal.addEventListener("abort", abort, { once: true });
    void gate.then(resolve);
  });
}

/**
 * Upload-Endpunkte wie der echte Server: `PUT /blobs`, tus unter `/uploads` (Ids `u1`, `u2`, …) und das
 * Anlegen von Assets und Versionen aus hochgeladenen Blobs. Neue Assets erscheinen in Suche und Versionsliste.
 */
async function uploadsApi(
  storage: FakeStorage,
  data: {
    assets: SearchHit[];
    projects: Project[];
    versions: Record<string, Version[]>;
  },
  request: Request,
  route: string,
  body: Record<string, unknown> | undefined,
  gate: Promise<void> | undefined,
) {
  const [method, path = ""] = route.split(" ");
  const sha256Of = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

  if (route === "PUT /blobs") {
    await waitFor(gate, request.signal);
    const bytes = new Uint8Array(await request.arrayBuffer());
    if (bytes.length === 0) return error(422, "invalid");
    const sha256 = sha256Of(bytes);
    const mime = request.headers.get("content-type") ?? "application/octet-stream";
    const known = storage.blobs.has(sha256);
    storage.blobs.set(sha256, { size: bytes.length, mime });
    return Response.json({ sha256, size: bytes.length, mime }, { status: known ? 200 : 201 });
  }

  if (route === "POST /uploads") {
    const id = `u${storage.tus.size + 1}`;
    const mime = atob(request.headers.get("upload-metadata")?.split(" ")[1] ?? "");
    const length = Number(request.headers.get("upload-length"));
    storage.tus.set(id, { length, offset: 0, mime, hash: createHash("sha256") });
    return new Response(null, { status: 201, headers: { location: `/api/v1/uploads/${id}` } });
  }
  const tus = path.match(/^\/uploads\/([^/]+)$/);
  if (tus) {
    const id = tus[1] ?? "";
    const upload = storage.tus.get(id);
    if (!upload) return error(404, "not_found");
    if (method === "HEAD") {
      return new Response(null, {
        headers: { "upload-offset": String(upload.offset), "upload-length": String(upload.length) },
      });
    }
    if (method === "DELETE") {
      storage.tus.delete(id);
      return new Response(null, { status: 204 });
    }
    if (method === "PATCH") {
      await waitFor(gate, request.signal);
      if (Number(request.headers.get("upload-offset")) !== upload.offset) {
        return new Response(null, { status: 409 });
      }
      const bytes = new Uint8Array(await request.arrayBuffer());
      upload.hash.update(bytes);
      upload.offset += bytes.length;
      const headers: Record<string, string> = { "upload-offset": String(upload.offset) };
      if (upload.offset === upload.length) {
        const sha256 = upload.hash.digest("hex");
        storage.blobs.set(sha256, { size: upload.length, mime: upload.mime });
        storage.tus.delete(id);
        headers["kiste-blob-sha256"] = sha256;
      }
      return new Response(null, { status: 204, headers });
    }
    return undefined;
  }

  type FileInput = { path: string; sha256: string; role: "main" | "extra" };
  /** Neue Version aus Blobs; wie der Server: unbekannter Blob heißt 422, die neue Version wird die aktuelle. */
  function addVersion(asset: SearchHit, input: { files: FileInput[]; note?: string }) {
    if (input.files.some((f) => !storage.blobs.has(f.sha256))) return error(422, "invalid");
    const files = input.files.map((f) => ({
      ...f,
      size: storage.blobs.get(f.sha256)?.size ?? 0,
      mime: storage.blobs.get(f.sha256)?.mime ?? "application/octet-stream",
    }));
    const versions = data.versions[asset.id] ?? [];
    data.versions[asset.id] = versions;
    const created = version(asset.id, versions.length + 1, {
      note: input.note ?? "",
      files,
      creator: { id: ME.id, handle: ME.handle, name: ME.name, kind: "human" },
      createdBy: ME.id,
    });
    versions.push(created);
    Object.assign(asset, {
      currentVersion: created.number,
      status: "draft",
      thumbnailSha256: null,
    });
    if (asset.typeAuto) {
      const main = files.find((f) => f.role === "main");
      asset.type = main?.mime.startsWith("image/") ? "image" : "other";
    }
    return created;
  }

  if (route === "POST /assets") {
    const target = data.projects.find((p) => p.slug === body?.project || p.id === body?.project);
    if (!target) return error(404, "not_found");
    const name = String(body?.name);
    // Wie der Server: Der Slug folgt dem Namen und bekommt bei Bedarf ein Zahlenende.
    const base = name.toLowerCase().replace(/\W+/g, "-");
    let slug = base;
    for (let i = 2; data.assets.some((a) => a.projectId === target.id && a.slug === slug); i++) {
      slug = `${base}-${i}`;
    }
    const asset = hit(target.slug, name, {
      slug,
      ref: `${target.slug}/${slug}`,
      currentVersion: null,
      status: null,
    });
    asset.id = `a-${target.slug}-${slug}`;
    data.assets.unshift(asset);
    const input = body?.version as { files: FileInput[]; note?: string } | undefined;
    if (input) {
      const created = addVersion(asset, input);
      if (created instanceof Response) {
        data.assets.shift();
        return created;
      }
    }
    return Response.json(asset, { status: 201 });
  }
  const versions = path.match(/^\/assets\/([^/]+)\/versions$/);
  if (method === "POST" && versions) {
    const asset = data.assets.find((a) => a.id === versions[1]);
    if (!asset) return error(404, "not_found");
    const created = addVersion(asset, body as { files: FileInput[]; note?: string });
    return created instanceof Response ? created : Response.json(created, { status: 201 });
  }
  return undefined;
}

/** Fake-Server für fetch: antwortet je nach Route und protokolliert die Requests. */
export function fakeServer(state: FakeState) {
  const calls: Call[] = [];
  // Kopie, damit Änderungen des Fake-Servers die Fixtures der Tests nicht verändern.
  const projects = structuredClone(state.projects ?? []);
  const assets = structuredClone(state.assets ?? []);
  const detail = structuredClone({ versions: state.versions ?? {}, renditions: state.renditions });
  const comments = structuredClone(state.comments ?? []);
  const users = structuredClone(state.users ?? []);
  const statusChanges = structuredClone(state.statusChanges ?? []);
  const elsewhere = new Map(Object.entries(structuredClone(state.decidedElsewhere ?? {})));
  const me = { ...ME, ...state.me };
  const tokenData: TokenData = {
    ...structuredClone({
      agents: state.agents ?? [],
      tokens: state.tokens ?? [],
      agentTokens: state.agentTokens ?? {},
    }),
    projects,
    me: { handle: me.handle, isAdmin: me.isAdmin },
    created: { count: 0 },
  };
  /** Die eigene Rolle ändert sich durch eine Mitglieder-Anfrage; `null`: Das Projekt ist für die Person weg. */
  const setOwnRole = (projectId: string, role: ProjectRole | null) => {
    if (role === null) {
      const at = projects.findIndex((p) => p.id === projectId);
      if (at >= 0 && !me.isAdmin) projects.splice(at, 1);
      if (!me.isAdmin) state.projects = state.projects?.filter((p) => p.id !== projectId);
      return;
    }
    state.projects = state.projects?.map((p) => (p.id === projectId ? { ...p, role } : p));
  };
  const storage: FakeStorage = { blobs: new Map(), tus: new Map() };
  const sets = {
    choices: new Map(Object.entries(structuredClone(state.choices ?? {}))),
    derived: new Map(Object.entries(structuredClone(state.derivedFrom ?? {}))),
    keys: new Map(),
  };
  const nths = new Map<string, number>();
  const guestLinkCount = { count: 0 };
  // Ohne Kopie: Ein Test kann prüfen, was angelegt oder widerrufen wurde, oder einen Link verschwinden lassen.
  const guestLinksOf = () => {
    state.guestLinks ??= {};
    return state.guestLinks;
  };
  const accounts = {
    // Ohne Kopie: Ein Test kann einen Link ungültig machen, als hätte ihn jemand anderes eingelöst.
    get links() {
      state.links ??= {};
      return state.links;
    },
    takenHandles: [
      me.handle,
      ...users.map((u) => u.handle),
      ...(state.agents ?? []).map((a) => a.handle),
    ],
    signIn: (user: { id: string; handle: string; name: string; isAdmin: boolean }) => {
      state.loggedIn = true;
      state.me = { id: user.id, handle: user.handle, name: user.name, isAdmin: user.isAdmin };
    },
    get accounts() {
      state.accounts ??= [account(me.handle, { id: me.id, name: me.name, isAdmin: me.isAdmin })];
      return state.accounts;
    },
    get me() {
      return { ...me, kind: "human" as const };
    },
    updateMe: (fields: { name?: string; isAdmin?: boolean }) => {
      state.me = { ...state.me, ...fields };
      Object.assign(me, fields);
    },
    get invitations() {
      state.invitations ??= [];
      return state.invitations;
    },
    projects,
    get publicUrl() {
      return state.publicUrl ?? "https://kiste.example";
    },
  };

  vi.stubGlobal(
    "fetch",
    // Der Client ruft `fetch(Adresse, Optionen)`, openapi-fetch `fetch(Request)`.
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      // Relative Adressen (der Text-Viewer lädt Dateien per `fetch("/api/v1/…")`) wie der Browser zum eigenen Ursprung.
      const request = new Request(
        typeof input === "string" ? new URL(input, window.location.origin) : input,
        init,
      );
      const url = new URL(request.url);
      const route = `${request.method} ${url.pathname.replace("/api/v1", "")}`;
      // Nur JSON lesen; Dateiinhalte (Uploads) gehören den Upload-Endpunkten.
      const json = request.headers.get("content-type")?.includes("json");
      const text = json ? await request.clone().text() : "";
      const body = text ? JSON.parse(text) : undefined;
      calls.push({
        route,
        body,
        headers: request.headers,
        query: url.searchParams,
        keepalive: request.keepalive,
      });
      const nth = (nths.get(route) ?? 0) + 1;
      nths.set(route, nth);
      // Wie der Server je Request: aktuelle Admin-Rechte und Rollen aus dem Zustand des Tests.
      Object.assign(me, ME, state.me);
      tokenData.me.isAdmin = me.isAdmin;
      for (const p of projects) {
        const role = state.projects?.find((s) => s.id === p.id)?.role;
        if (role) p.role = role;
      }
      const intercepted = state.intercept?.({ route, body, nth });
      if (intercepted === "offline") throw new TypeError("Failed to fetch");
      if (intercepted === "fail") return error(500, "internal_error");
      if (route === "GET /projects") await state.projectsBlocked;
      await state.blocked?.[route];
      if (route === "POST /tokens" || /^POST \/agents\/[^/]+\/tokens$/.test(route)) {
        await state.tokensBlocked;
      }
      if (state.failing?.includes(route)) return error(500, "internal_error");
      if (state.offline?.includes(route)) throw new TypeError("Failed to fetch");
      const denied = state.denied?.[route];
      if (denied) return error(403, denied);
      const conflict = state.conflicts?.[route];
      if (conflict) return error(409, conflict);
      // Öffentlich wie beim Server (Gast-Links): ohne Anmeldung.
      const guest = guestApi(state.shared ?? {}, route, request);
      if (guest) return guest;
      switch (route) {
        case "GET /setup":
          return Response.json({ required: state.setupRequired ?? false });
        case "POST /setup":
          if (
            state.adminToken &&
            request.headers.get("authorization") !== `Bearer ${state.adminToken}`
          ) {
            return error(401, "unauthorized");
          }
          state.loggedIn = true;
          state.setupRequired = false;
          return Response.json(ME, { status: 201 });
        case "GET /auth/me":
          return state.loggedIn
            ? Response.json({
                auth: "session",
                user: { ...me, kind: "human" },
                isAdmin: me.isAdmin,
                scopes: ["read", "write", "comment"],
                // Wie der Server: Ein Admin erreicht alle Projekte als Projekt-Admin, sonst gilt die Rolle je Projekt.
                allProjects: me.isAdmin,
                projects: [...projects]
                  .sort((a, b) => (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0))
                  .map((p) => ({ id: p.id, slug: p.slug, role: roleIn(p, me) })),
                token: null,
              } satisfies Me)
            : error(401, "unauthorized");
        case "POST /auth/login":
          if (body.password !== PASSWORD) return error(401, "invalid_credentials");
          state.loggedIn = true;
          return Response.json(ME);
        case "POST /auth/logout":
          state.loggedIn = false;
          return new Response(null, { status: 204 });
        case "POST /auth/password":
          return state.loggedIn ? new Response(null, { status: 204 }) : error(401, "unauthorized");
        // Öffentlich wie beim Server: vor dem `default`, der eine Anmeldung verlangt.
        case "POST /account-links/lookup":
        case "POST /account-links/redeem":
          return accountsApi(accounts, route, body) ?? error(404, "not_found");
        default: {
          if (!state.loggedIn) return error(401, "unauthorized");
          // Die Besetzungen bleiben stehen: „Alles gesehen“ ändert sie (`castApi`).
          state.cast ??= {};
          const castStore = state.cast;
          const response =
            (await uploadsApi(
              storage,
              { assets, projects, versions: detail.versions },
              request,
              route,
              body,
              state.uploadsBlocked,
            )) ??
            inboxApi(
              {
                inbox: state.inbox ?? {},
                assets,
                comments,
                me,
                decided: (setId) => Boolean(sets.choices.get(setId)?.decision),
              },
              route,
              url.searchParams,
            ) ??
            castApi(castStore, assets, projects, route, url.searchParams, body) ??
            commentsApi(
              { assets, comments, users, versions: detail.versions, me },
              route,
              body,
              url.searchParams,
            ) ??
            statusApi(
              { assets, versions: detail.versions, statusChanges, comments, me, elsewhere },
              route,
              body,
            ) ??
            (await candidatesApi(
              { assets, projects, versions: detail.versions, me, ...sets },
              route,
              body,
              url.searchParams,
              request.headers,
            )) ??
            tokensApi(tokenData, route, body) ??
            guestLinksApi(
              {
                links: guestLinksOf(),
                assets,
                projects,
                versions: detail.versions,
                me: { ...me, kind: "human" },
                publicUrl: state.publicUrl ?? "https://kiste.example",
                created: guestLinkCount,
              },
              route,
              body,
            ) ??
            auditApi({ events: state.audit ?? [], projects, me }, route, url.searchParams) ??
            invitationAdminApi(accounts, route, body) ??
            accountAdminApi(accounts, route, body) ??
            membersApi(
              {
                members: state.members ?? {},
                setMembers: (slug, list) => {
                  state.members = { ...state.members, [slug]: list };
                },
                users,
                projects,
                me,
                setOwnRole,
              },
              route,
              body,
            ) ??
            usageApi(
              {
                get usage() {
                  state.usage ??= {};
                  return state.usage;
                },
                get consumers() {
                  state.consumers ??= {};
                  return state.consumers;
                },
                projects,
                me,
                roleIn: (p) => roleIn(p, me),
              },
              route,
            ) ??
            projectsApi(projects, me, route, body) ??
            assetsApi(
              { ...detail, runs: state.runs },
              assets,
              projects,
              route,
              body,
              url.searchParams,
            ) ??
            searchApi(assets, route, url.searchParams) ??
            error(404, "not_found");
          // Die Anfrage ist ausgeführt, aber die Antwort kommt nie an.
          if (intercepted === "lost") throw new TypeError("Failed to fetch");
          return response;
        }
      }
    }),
  );
  return calls;
}

/** Beobachter der Liste, die gerade ein Element beobachten (jsdom hat keinen IntersectionObserver). */
const observers = new Set<FakeIntersectionObserver>();
class FakeIntersectionObserver {
  callback: IntersectionObserverCallback;
  constructor(callback: IntersectionObserverCallback) {
    this.callback = callback;
  }
  observe() {
    observers.add(this);
  }
  unobserve() {}
  disconnect() {
    observers.delete(this);
  }
}

/** Der Nutzer scrollt ans Ende der Liste: alle Beobachter melden ihr Element als sichtbar. */
export function scrollToEnd() {
  for (const observer of [...observers]) {
    observer.callback(
      [{ isIntersecting: true } as IntersectionObserverEntry],
      observer as unknown as IntersectionObserver,
    );
  }
}

export function renderApp(path: string) {
  window.scrollTo = vi.fn(); // jsdom kennt kein scrollTo, der Router ruft es auf
  // Zurückgehaltene Aktionen an Sets liegen außerhalb von React: Die eines früheren Tests gehören nicht hierher.
  heldActions.clear();
  observers.clear();
  vi.stubGlobal("IntersectionObserver", FakeIntersectionObserver);
  const { router, queryClient } = createAppRouter(createMemoryHistory({ initialEntries: [path] }));
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return router;
}

/**
 * Lässt alle geladenen Abfragen im Hintergrund nachladen und wartet, bis das durch ist und die Seite es gezeigt hat.
 * Ohne Wiederholen: Sonst wartet jedes gescheiterte Nachladen eine Sekunde (`retry` in `createAppRouter`).
 */
export async function refetchOnce(queryClient: QueryClient) {
  for (const query of queryClient.getQueryCache().findAll()) {
    query.setOptions({ ...query.options, retry: false });
  }
  await act(async () => {
    await queryClient.invalidateQueries();
    // React Query meldet den neuen Stand den Beobachtern erst im nächsten Takt.
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

export const type = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });

/**
 * Das Popover „Filter“ der Bibliothek (ADR 0029): öffnet es, wenn es zu ist, und gibt es zurück. Es hängt per Portal am
 * Ende von `body`, nicht in `main`; solange es offen ist, findet auch `type` seine Felder.
 */
export async function libraryFilters() {
  const open = screen.queryByRole("dialog", { name: "Filters" });
  if (open) return within(open);
  fireEvent.click(screen.getByRole("button", { name: /^Filters/ }));
  return within(await screen.findByRole("dialog", { name: "Filters" }));
}

/** Wählt im Popover „Filter“ den Wert eines Umschalters (Kind, Type, Status, In the game). */
export async function chooseFilter(group: string, option: string) {
  const radios = within((await libraryFilters()).getByRole("radiogroup", { name: group }));
  fireEvent.click(radios.getByRole("radio", { name: option }));
}

/** Der gewählte Wert eines Umschalters im Popover „Filter“ (das Popover muss offen sein). */
export const chosenFilter = (group: string) =>
  screen.getByRole("radiogroup", { name: group }).querySelector("[aria-checked=true]")?.textContent;

/** Öffnet das Menü der Sortierung der Bibliothek und gibt seine Einträge zurück. */
export async function sortMenu() {
  fireEvent.keyDown(screen.getByRole("button", { name: /^Sort by: / }), { key: "Enter" });
  return screen.findAllByRole("menuitemradio");
}

/** Wählt eine Sortierung im Menü der Bibliothek. */
export async function sortBy(label: string) {
  await sortMenu();
  fireEvent.click(screen.getByRole("menuitemradio", { name: label }));
}

/** Die angezeigte Sortierung der Bibliothek (Name des Knopfes, etwa „Sort by: Newest first“). */
export const shownSort = () =>
  screen.getByRole("button", { name: /^Sort by: / }).getAttribute("aria-label");

/**
 * Namen der Treffer der Bibliothek in der Reihenfolge der Liste, in der Tabelle wie im Raster (direkte DOM-Abfrage:
 * Rollenabfragen sind bei 1.000 Treffern zu langsam).
 */
export const hitNames = () =>
  [...document.querySelectorAll("main [data-hit-name]")].map((el) =>
    el.getAttribute("data-hit-name"),
  );

/** Namen der Zeilen der Besetzung (Projektseite, ADR 0025) in der Reihenfolge der Liste. */
export const castNames = () =>
  [...document.querySelectorAll("main [data-cast-row]")].map((el) =>
    el.getAttribute("data-cast-row"),
  );

/** Die Zeile der Tabelle (oder Kachel des Rasters) mit diesem Namen. */
export const hitRow = (name: string) => {
  const link = [...document.querySelectorAll("main [data-hit-name]")].find(
    (el) => el.getAttribute("data-hit-name") === name,
  );
  const row = link?.closest('[role="row"], li');
  if (!row) throw new Error(`Kein Treffer „${name}“ in der Liste`);
  return within(row as HTMLElement);
};

/** Die Einträge des Menüs „…“ der Asset-Seite (ADR 0029); öffnet es, falls es zu ist. */
export async function assetMenu() {
  if (!screen.queryByRole("menu")) {
    fireEvent.keyDown(await screen.findByRole("button", { name: "More actions" }), {
      key: "Enter",
    });
  }
  return within(await screen.findByRole("menu"));
}

/** Wählt im Menü „…“ der Asset-Seite den Eintrag `name` (ADR 0029); früher war das ein Knopf im Kopf. */
export async function chooseAssetAction(name: string) {
  fireEvent.click((await assetMenu()).getByRole("menuitem", { name }));
}
