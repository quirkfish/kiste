// `useRole` und `useCan` (#189, `lib/can.ts`): fail closed, globale Admins sofort, ein Rollenwechsel kommt beim Fokus an.
import { focusManager, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, expect, test } from "vitest";
import { type ProjectAction, useCan, useRole } from "@/lib/can";
import { createAppRouter } from "./router";
import { asRole } from "./test-roles";
import { type FakeState, fakeServer, project } from "./test-utils";

afterEach(() => {
  focusManager.setFocused(undefined);
  cleanup();
});

/** Rendert die Hooks mit dem Query-Client der App (gleiche Vorgaben wie im Betrieb) gegen den Fake-Server. */
function hooks(state: Omit<FakeState, "loggedIn">, projectRef: string | undefined) {
  const full: FakeState = { loggedIn: true, ...state };
  const calls = fakeServer(full);
  const { queryClient } = createAppRouter();
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
  const actions: ProjectAction[] = ["read", "comment", "write", "manage"];
  const view = renderHook(
    () => ({
      role: useRole(projectRef),
      can: Object.fromEntries(actions.map((a) => [a, useCan(projectRef, a)])) as Record<
        ProjectAction,
        boolean
      >,
    }),
    { wrapper },
  );
  return { ...view, calls, state: full };
}

const none = { read: false, comment: false, write: false, manage: false };

test("Rolle aus der Projektliste, per Slug und per ID", async () => {
  const bySlug = hooks(asRole("commenter"), "space-boys");
  await waitFor(() =>
    expect(bySlug.result.current.role).toEqual({ role: "commenter", loading: false }),
  );
  expect(bySlug.result.current.can).toEqual({
    read: true,
    comment: true,
    write: false,
    manage: false,
  });
  cleanup();

  const byId = hooks(asRole("project_admin"), "id-space-boys");
  await waitFor(() => expect(byId.result.current.can.manage).toBe(true));
});

test("fail closed: solange die Projektliste lädt, ist nichts erlaubt", async () => {
  let release = () => {};
  const projectsBlocked = new Promise<void>((resolve) => {
    release = resolve;
  });
  const { result } = hooks({ ...asRole("editor"), projectsBlocked }, "space-boys");
  // `me` ist da, die Liste nicht: kein Recht, auch nicht `read`.
  await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
  expect(result.current.role).toEqual({ role: undefined, loading: true });
  expect(result.current.can).toEqual(none);

  await act(async () => release());
  await waitFor(() => expect(result.current.can.write).toBe(true));
  expect(result.current.can.manage).toBe(false);
});

test("fail closed: ohne Eintrag zum Projekt, ohne Rolle und ohne Projekt nichts", async () => {
  const unknown = hooks(asRole("project_admin"), "moon-base");
  await waitFor(() => expect(unknown.result.current.role.loading).toBe(false));
  expect(unknown.result.current.can).toEqual(none);
  cleanup();

  // Ein Projekt ohne `role` (alte oder fehlerhafte Antwort) gibt nichts frei.
  const roleless = project("space-boys");
  // biome-ignore lint/suspicious/noExplicitAny: Absichtlich ein Projekt ohne Pflichtfeld, wie eine fehlerhafte Antwort.
  delete (roleless as any).role;
  const missing = hooks({ me: { isAdmin: false }, projects: [roleless] }, "space-boys");
  await waitFor(() => expect(missing.result.current.role.loading).toBe(false));
  expect(missing.result.current.can).toEqual(none);
  cleanup();

  const without = hooks(asRole("project_admin"), undefined);
  await waitFor(() => expect(without.result.current.role.loading).toBe(false));
  expect(without.result.current.can).toEqual(none);
});

test("globale Admins: sofort alles, ohne auf die Projektliste zu warten, auch ohne Projekt", async () => {
  const projectsBlocked = new Promise<void>(() => {});
  const { result } = hooks({ projects: [project("space-boys")], projectsBlocked }, "space-boys");
  await waitFor(() =>
    expect(result.current.can).toEqual({ read: true, comment: true, write: true, manage: true }),
  );
  expect(result.current.role.loading).toBe(true);
  cleanup();

  const without = hooks({ projects: [] }, undefined);
  await waitFor(() => expect(without.result.current.can.manage).toBe(true));
});

test("ein Rollenwechsel kommt beim Fokus an, ohne Neuladen", async () => {
  const { result, calls, state } = hooks(asRole("editor"), "space-boys");
  await waitFor(() => expect(result.current.role.role).toBe("editor"));
  const before = calls.filter((c) => c.route === "GET /projects").length;

  // Ein Admin stuft die Person herab; der Server kennt die neue Rolle ab der nächsten Anfrage.
  state.projects = [project("space-boys", { role: "viewer" })];
  act(() => {
    focusManager.setFocused(false);
    focusManager.setFocused(true);
  });

  await waitFor(() => expect(result.current.role.role).toBe("viewer"));
  expect(calls.filter((c) => c.route === "GET /projects").length).toBe(before + 1);
  expect(result.current.can).toEqual({ read: true, comment: false, write: false, manage: false });
});
