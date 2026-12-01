// `RoleNotice`: the quiet notice for viewers and commenters, nothing for everyone else and while loading.
import "./i18n";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import i18n from "i18next";
import { afterEach, expect, test } from "vitest";
import { meQuery, projectsQuery } from "@/api";
import { RoleNotice } from "@/components/role-notice";
import { createAppRouter } from "./router";
import { asRole } from "./test-roles";
import { type FakeState, fakeServer, project } from "./test-utils";

afterEach(cleanup);

/** Renders the notice and waits until `me` and (unless blocked) the project list have loaded. */
async function notice(state: Omit<FakeState, "loggedIn">, ref = "moonbase") {
  fakeServer({ loggedIn: true, ...state });
  const { queryClient } = createAppRouter();
  const view = render(
    <QueryClientProvider client={queryClient}>
      <RoleNotice project={ref} />
    </QueryClientProvider>,
  );
  await waitFor(() => expect(queryClient.getQueryState(meQuery.queryKey)?.status).toBe("success"));
  if (!state.projectsBlocked) {
    await waitFor(() =>
      expect(queryClient.getQueryState(projectsQuery.queryKey)?.status).toBe("success"),
    );
  }
  return view;
}

test("viewer: view only", async () => {
  await notice(asRole("viewer"));
  const text = await screen.findByText("In this project you can only view.");
  expect(text.tagName).toBe("P");
  expect(screen.queryByRole("alert")).toBeNull();
});

test("commenter: view and comment, also by project ID", async () => {
  await notice(asRole("commenter"), "id-moonbase");
  expect(await screen.findByText("In this project you can view and comment.")).toBeTruthy();
});

test.each(["editor", "project_admin"] as const)("%s: no notice", async (role) => {
  const { container } = await notice(asRole(role));
  expect(container.textContent).toBe("");
});

test("global admins: no notice", async () => {
  const { container } = await notice({ projects: [project("moonbase")] });
  expect(container.textContent).toBe("");
});

test("loading: no notice", async () => {
  const { container } = await notice({
    ...asRole("viewer"),
    projectsBlocked: new Promise(() => {}),
  });
  await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
  expect(container.textContent).toBe("");
});

// German UI strings from de.json.
test("in German", async () => {
  try {
    await i18n.changeLanguage("de");
    await notice(asRole("viewer"));
    expect(await screen.findByText("In diesem Projekt kannst du nur ansehen.")).toBeTruthy();
    cleanup();
    await notice(asRole("commenter"));
    expect(
      await screen.findByText("In diesem Projekt kannst du ansehen und kommentieren."),
    ).toBeTruthy();
  } finally {
    await i18n.changeLanguage("en");
  }
});
