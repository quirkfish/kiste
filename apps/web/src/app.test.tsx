import "./i18n";
import { QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, RouterProvider } from "@tanstack/react-router";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { createAppRouter } from "./router";

const ME = { id: "u1", handle: "rainer", name: "Rainer", isAdmin: true };
const PASSWORD = "richtiges-passwort";

/** Fake-Server für fetch: antwortet je nach Route und protokolliert die Requests. */
function fakeServer(state: { loggedIn: boolean; setupRequired?: boolean }) {
  const calls: { route: string; body?: Record<string, string>; headers: Headers }[] = [];
  const error = (status: number, code: string) =>
    Response.json({ error: { code, message: code } }, { status });

  vi.stubGlobal(
    "fetch",
    vi.fn(async (request: Request) => {
      const route = `${request.method} ${new URL(request.url).pathname.replace("/api/v1", "")}`;
      const text = await request.clone().text();
      const body = text ? JSON.parse(text) : undefined;
      calls.push({ route, body, headers: request.headers });
      switch (route) {
        case "GET /health":
          return Response.json({ status: "ok", version: "1.2.3" });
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
          return error(404, "not_found");
      }
    }),
  );
  return calls;
}

function renderApp(path: string) {
  window.scrollTo = vi.fn(); // jsdom kennt kein scrollTo, der Router ruft es auf
  const { router, queryClient } = createAppRouter(createMemoryHistory({ initialEntries: [path] }));
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return router;
}

const type = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });

afterEach(cleanup);

test("Startseite zeigt die Server-Version", async () => {
  fakeServer({ loggedIn: true });
  renderApp("/");
  expect(await screen.findByText(/1\.2\.3/)).toBeTruthy();
});

test("ohne Anmeldung zum Login, danach zurück zur gewünschten Seite", async () => {
  const calls = fakeServer({ loggedIn: false });
  const router = renderApp("/password");

  await screen.findByRole("heading", { name: "Sign in" });
  expect(router.state.location.search).toEqual({ redirect: "/password" });

  type("Handle", "rainer");
  type("Password", "falsch");
  fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
  expect((await screen.findByRole("alert")).textContent).toBe("Wrong handle or password");

  type("Password", PASSWORD);
  fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
  await screen.findByRole("heading", { name: "Change password" });
  expect(calls.filter((c) => c.route === "POST /auth/login").map((c) => c.body)).toEqual([
    { handle: "rainer", password: "falsch" },
    { handle: "rainer", password: PASSWORD },
  ]);
});

test("Einrichtung, solange es keinen Benutzer gibt; schickt das Admin-Token", async () => {
  const calls = fakeServer({ loggedIn: false, setupRequired: true });
  renderApp("/");

  await screen.findByRole("heading", { name: "Setup" });
  type("Admin token", "admin-token-123");
  type("Name", "Rainer");
  type("Handle", "rainer");
  type("Password", PASSWORD);
  type("Repeat password", "anders");
  fireEvent.click(screen.getByRole("button", { name: "Set up" }));
  expect((await screen.findByRole("alert")).textContent).toBe("The passwords do not match");

  type("Repeat password", PASSWORD);
  fireEvent.click(screen.getByRole("button", { name: "Set up" }));
  expect(await screen.findByText(/1\.2\.3/)).toBeTruthy();
  const setup = calls.find((c) => c.route === "POST /setup");
  expect(setup?.headers.get("authorization")).toBe("Bearer admin-token-123");
  expect(setup?.body).toEqual({ name: "Rainer", handle: "rainer", password: PASSWORD });
});

test("401 während der Arbeit führt zum Login mit Rücksprung", async () => {
  const state = { loggedIn: true };
  fakeServer(state);
  const router = renderApp("/password");
  await screen.findByRole("heading", { name: "Change password" });

  state.loggedIn = false; // Session abgelaufen
  type("Current password", PASSWORD);
  type("New password", "neues-passwort");
  type("Repeat new password", "neues-passwort");
  fireEvent.click(screen.getByRole("button", { name: "Change password" }));

  await screen.findByRole("heading", { name: "Sign in" });
  expect(router.state.location.search).toEqual({ redirect: "/password" });
});

test("Benutzermenü meldet ab", async () => {
  const calls = fakeServer({ loggedIn: true });
  renderApp("/");
  const trigger = await screen.findByRole("button", { name: "User menu" });
  fireEvent.keyDown(trigger, { key: "Enter" });
  fireEvent.click(await screen.findByRole("menuitem", { name: "Sign out" }));

  await screen.findByRole("heading", { name: "Sign in" });
  expect(calls.map((c) => c.route)).toContain("POST /auth/logout");
});
