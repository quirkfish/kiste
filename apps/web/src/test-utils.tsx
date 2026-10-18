// Gemeinsame Helfer der Oberflächen-Tests: Fake-Server für fetch und Rendern der App ab einer Adresse.
import "./i18n";
import type { Project, RenditionList, SearchHit, Version } from "@kiste/api";
import { QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, RouterProvider } from "@tanstack/react-router";
import { fireEvent, render, screen } from "@testing-library/react";
import { vi } from "vitest";
import { createAppRouter } from "./router";

export const ME = { id: "u1", handle: "rainer", name: "Rainer", isAdmin: true };
export const PASSWORD = "richtiges-passwort";

export type FakeState = {
  loggedIn: boolean;
  setupRequired?: boolean;
  projects?: Project[];
  /** Assets für `GET /search`, neueste zuerst; der Fake filtert und blättert wie der Server, nur einfacher. */
  assets?: SearchHit[];
  /** Versionen je Asset-ID, älteste zuerst (`GET /assets/{id}/versions`). */
  versions?: Record<string, Version[]>;
  /** Renditions je `<Asset-ID>/<Versionsnummer>`; ohne Eintrag antwortet der Fake mit `none` und keiner Rendition. */
  renditions?: Record<string, RenditionList>;
  /** Routen (`GET /projects`), die mit 500 antworten, solange sie in der Liste stehen. */
  failing?: string[];
  /** `GET /projects` antwortet erst, wenn dieses Promise erfüllt ist (für den Ladezustand). */
  projectsBlocked?: Promise<void>;
};
export type Call = {
  route: string;
  body?: Record<string, string>;
  headers: Headers;
  query: URLSearchParams;
};

const NOW = "2026-01-01T00:00:00.000Z";

export function project(slug: string, fields: Partial<Project> = {}): Project {
  return {
    id: `id-${slug}`,
    slug,
    name: slug,
    description: "",
    archivedAt: null,
    createdAt: NOW,
    updatedAt: NOW,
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
    type: "image",
    typeAuto: true,
    tags: [],
    status: "draft",
    currentVersion: 1,
    archivedAt: null,
    createdAt: NOW,
    updatedAt: NOW,
    thumbnailSha256: null,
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

/** Projekt-Endpunkte wie der echte Server: nach Name sortiert, Slug eindeutig, 404/409 im API-Format. */
function projectsApi(projects: Project[], route: string, body?: Record<string, string>) {
  const [method, path = ""] = route.split(" ");
  const match = path.match(/^\/projects(?:\/([^/]+)(?:\/(archive|unarchive))?)?$/);
  if (!match) return undefined;
  const [, ref, action] = match;

  if (!ref) {
    if (method === "GET") {
      return Response.json({ items: [...projects].sort((a, b) => a.name.localeCompare(b.name)) });
    }
    if (method === "POST") {
      if (projects.some((p) => p.slug === body?.slug)) return error(409, "conflict");
      const created = project(body?.slug ?? "", body);
      projects.push(created);
      return Response.json(created, { status: 201 });
    }
    return undefined;
  }

  const found = projects.find((p) => p.id === ref || p.slug === ref);
  if (!found) return error(404, "not_found");
  if (method === "GET" && !action) return Response.json(found);
  if (method === "PATCH" && !action) {
    Object.assign(found, body);
    return Response.json(found);
  }
  if (method === "POST" && action) {
    found.archivedAt = action === "archive" ? NOW : null;
    return Response.json(found);
  }
  return undefined;
}

/**
 * Asset-Endpunkte wie der echte Server: Asset per Adresse, Ändern, Archivieren, Verschieben, Tags, Versionen
 * und „als aktuell markieren“ (mit dem Thumbnail der Version in der Liste).
 */
function assetsApi(
  state: Pick<FakeState, "versions" | "renditions">,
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

  const number = rest.match(/^versions\/(\d+)\/(make-current|renditions)$/);
  const found = versions.find((v) => v.number === Number(number?.[1]));
  if (!number) return undefined;
  if (!found) return error(404, "not_found");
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

/** `GET /search` und `GET /tags`: Filter wie beim Server, der Suchbegriff trifft nur den Namen. */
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
  const q = param("q")?.toLowerCase();
  const project = param("project");
  const matching = assets.filter(
    (a) =>
      (!project || a.projectSlug === project || a.projectId === project) &&
      (!param("type") || a.type === param("type")) &&
      (!param("status") || a.status === param("status")) &&
      (!tag || a.tags.some((t) => t === tag || t.startsWith(`${tag}/`))) &&
      (!q || a.name.toLowerCase().includes(q)) &&
      (param("archive") === "all" || !a.archivedAt),
  );
  if (param("sort") === "name") matching.sort((a, b) => a.name.localeCompare(b.name));
  // Der Cursor ist hier die Anzahl der schon gelieferten Treffer.
  const start = Number(param("cursor") ?? 0);
  const limit = Number(param("limit") ?? 50);
  return Response.json({
    items: matching.slice(start, start + limit),
    nextCursor: start + limit < matching.length ? String(start + limit) : undefined,
  });
}

/** Fake-Server für fetch: antwortet je nach Route und protokolliert die Requests. */
export function fakeServer(state: FakeState) {
  const calls: Call[] = [];
  // Kopie, damit Änderungen des Fake-Servers die Fixtures der Tests nicht verändern.
  const projects = structuredClone(state.projects ?? []);
  const assets = structuredClone(state.assets ?? []);
  const detail = structuredClone({ versions: state.versions, renditions: state.renditions });

  vi.stubGlobal(
    "fetch",
    vi.fn(async (request: Request) => {
      const url = new URL(request.url);
      const route = `${request.method} ${url.pathname.replace("/api/v1", "")}`;
      const text = await request.clone().text();
      const body = text ? JSON.parse(text) : undefined;
      calls.push({ route, body, headers: request.headers, query: url.searchParams });
      if (route === "GET /projects") await state.projectsBlocked;
      if (state.failing?.includes(route)) return error(500, "internal_error");
      switch (route) {
        case "GET /setup":
          return Response.json({ required: state.setupRequired ?? false });
        case "POST /setup":
          state.loggedIn = true;
          state.setupRequired = false;
          return Response.json(ME, { status: 201 });
        case "GET /auth/me":
          return state.loggedIn ? Response.json(ME) : error(401, "unauthorized");
        case "POST /auth/login":
          if (body.password !== PASSWORD) return error(401, "invalid_credentials");
          state.loggedIn = true;
          return Response.json(ME);
        case "POST /auth/logout":
          state.loggedIn = false;
          return new Response(null, { status: 204 });
        case "POST /auth/password":
          return state.loggedIn ? new Response(null, { status: 204 }) : error(401, "unauthorized");
        default:
          if (!state.loggedIn) return error(401, "unauthorized");
          return (
            projectsApi(projects, route, body) ??
            assetsApi(detail, assets, projects, route, body, url.searchParams) ??
            searchApi(assets, route, url.searchParams) ??
            error(404, "not_found")
          );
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

export const type = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
