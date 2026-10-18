import { cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";
import { fakeServer, PASSWORD, renderApp, type } from "./test-utils";

afterEach(cleanup);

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
  await screen.findByRole("heading", { name: "Projects", level: 1 });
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
