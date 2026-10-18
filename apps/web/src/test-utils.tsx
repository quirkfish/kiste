// Gemeinsame Helfer der Oberflächen-Tests: Fake-Server für fetch und Rendern der App ab einer Adresse.
import "./i18n";
import type { Project } from "@kiste/api";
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
  /** Routen (`GET /projects`), die mit 500 antworten, solange sie in der Liste stehen. */
  failing?: string[];
  /** `GET /projects` antwortet erst, wenn dieses Promise erfüllt ist (für den Ladezustand). */
  projectsBlocked?: Promise<void>;
};
export type Call = { route: string; body?: Record<string, string>; headers: Headers };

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

/** Fake-Server für fetch: antwortet je nach Route und protokolliert die Requests. */
export function fakeServer(state: FakeState) {
  const calls: Call[] = [];
  // Kopie, damit Änderungen des Fake-Servers die Fixtures der Tests nicht verändern.
  const projects = structuredClone(state.projects ?? []);

  vi.stubGlobal(
    "fetch",
    vi.fn(async (request: Request) => {
      const route = `${request.method} ${new URL(request.url).pathname.replace("/api/v1", "")}`;
      const text = await request.clone().text();
      const body = text ? JSON.parse(text) : undefined;
      calls.push({ route, body, headers: request.headers });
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
          return projectsApi(projects, route, body) ?? error(404, "not_found");
      }
    }),
  );
  return calls;
}

export function renderApp(path: string) {
  window.scrollTo = vi.fn(); // jsdom kennt kein scrollTo, der Router ruft es auf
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
