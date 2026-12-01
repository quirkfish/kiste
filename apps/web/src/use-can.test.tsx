// `useRole` and `useCan` (`lib/can.ts`): fail closed, global admins at once, a role change arrives on focus.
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

/** Renders the hooks with the app's query client (same defaults as in production) against the fake server. */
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

test("role from the project list, by slug and by ID", async () => {
  const bySlug = hooks(asRole("commenter"), "moonbase");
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

  const byId = hooks(asRole("project_admin"), "id-moonbase");
  await waitFor(() => expect(byId.result.current.can.manage).toBe(true));
});

test("fail closed: nothing is allowed while the project list loads", async () => {
  let release = () => {};
  const projectsBlocked = new Promise<void>((resolve) => {
    release = resolve;
  });
  const { result } = hooks({ ...asRole("editor"), projectsBlocked }, "moonbase");
  // `me` is there, the list is not: no permission, not even `read`.
  await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
  expect(result.current.role).toEqual({ role: undefined, loading: true });
  expect(result.current.can).toEqual(none);

  await act(async () => release());
  await waitFor(() => expect(result.current.can.write).toBe(true));
  expect(result.current.can.manage).toBe(false);
});

test("fail closed: nothing without an entry for the project, without a role or without a project", async () => {
  const unknown = hooks(asRole("project_admin"), "starfield");
  await waitFor(() => expect(unknown.result.current.role.loading).toBe(false));
  expect(unknown.result.current.can).toEqual(none);
  cleanup();

  // A project without `role` (old or faulty response) grants nothing.
  const roleless = project("moonbase");
  // biome-ignore lint/suspicious/noExplicitAny: deliberately a project without a required field, like a faulty response.
  delete (roleless as any).role;
  const missing = hooks({ me: { isAdmin: false }, projects: [roleless] }, "moonbase");
  await waitFor(() => expect(missing.result.current.role.loading).toBe(false));
  expect(missing.result.current.can).toEqual(none);
  cleanup();

  const without = hooks(asRole("project_admin"), undefined);
  await waitFor(() => expect(without.result.current.role.loading).toBe(false));
  expect(without.result.current.can).toEqual(none);
});

test("global admins: everything at once, without waiting for the project list, even without a project", async () => {
  const projectsBlocked = new Promise<void>(() => {});
  const { result } = hooks({ projects: [project("moonbase")], projectsBlocked }, "moonbase");
  await waitFor(() =>
    expect(result.current.can).toEqual({ read: true, comment: true, write: true, manage: true }),
  );
  expect(result.current.role.loading).toBe(true);
  cleanup();

  const without = hooks({ projects: [] }, undefined);
  await waitFor(() => expect(without.result.current.can.manage).toBe(true));
});

test("a role change arrives on focus, without reloading", async () => {
  const { result, calls, state } = hooks(asRole("editor"), "moonbase");
  await waitFor(() => expect(result.current.role.role).toBe("editor"));
  const before = calls.filter((c) => c.route === "GET /projects").length;

  // An admin demotes the person; the server knows the new role from the next request on.
  state.projects = [project("moonbase", { role: "viewer" })];
  act(() => {
    focusManager.setFocused(false);
    focusManager.setFocused(true);
  });

  await waitFor(() => expect(result.current.role.role).toBe("viewer"));
  expect(calls.filter((c) => c.route === "GET /projects").length).toBe(before + 1);
  expect(result.current.can).toEqual({ read: true, comment: false, write: false, manage: false });
});
