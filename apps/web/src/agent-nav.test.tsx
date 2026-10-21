import { cleanup, screen, within } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { fakeServer, project, renderApp } from "./test-utils";

// Die Agenten der Seitenleiste und `lastActiveAt` (ADR 0016, #184): Der Server teilt die letzte Nutzung nur globalen
// Admins mit. Fehlt das Feld, heißt das „nicht mitgeteilt“, nicht „noch nie aktiv“.

const SPACE = project("space-boys", { name: "Space Boys" });

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const agents = async () => within(await screen.findByRole("navigation", { name: "Agents" }));

test("ein Zeitpunkt heißt „aktiv vor …“, `null` „noch nie aktiv“, ein fehlendes Feld nur der Name", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-10-20T12:00:00.000Z"));
  fakeServer({
    loggedIn: true,
    users: [
      { id: "a1", handle: "blender", name: "Blender", kind: "agent", lastActiveAt: null },
      {
        id: "a2",
        handle: "comfy-bot",
        name: "ComfyUI",
        kind: "agent",
        lastActiveAt: "2026-10-20T11:58:00.000Z",
      },
      { id: "a3", handle: "claude", name: "Claude", kind: "agent" },
    ],
  });
  renderApp("/bibliothek");

  const nav = await agents();
  const comfy = await nav.findByRole("link", { name: /^ComfyUI/ });
  expect(comfy.textContent).toBe("ComfyUI active 2 minutes ago");
  expect(comfy.querySelector("[data-active=true]")).toBeTruthy();

  const blender = nav.getByRole("link", { name: /^Blender/ });
  expect(blender.textContent).toBe("Blender never active");
  expect(blender.querySelector("[data-active=false]")).toBeTruthy();

  // Nicht mitgeteilt: keine Aktivitätszeile, kein „aktiv“-Punkt, nur der Name.
  const claude = nav.getByRole("link", { name: /^Claude/ });
  expect(claude.textContent).toBe("Claude");
  expect(claude.querySelector("[data-active=true]")).toBeNull();
});

test("eine Person ohne Admin-Rechte bekommt `lastActiveAt` nicht: kein Agent heißt „noch nie aktiv“", async () => {
  fakeServer({
    loggedIn: true,
    me: { isAdmin: false },
    projects: [SPACE],
    users: [
      { id: "a1", handle: "blender", name: "Blender", kind: "agent" },
      { id: "a2", handle: "comfy-bot", name: "ComfyUI", kind: "agent" },
    ],
  });
  renderApp("/bibliothek");

  const nav = await agents();
  const links = await nav.findAllByRole("link");
  expect(links.map((link) => link.textContent)).toEqual(["Blender", "ComfyUI"]);
  expect(nav.queryByText(/never active|active/)).toBeNull();
});
