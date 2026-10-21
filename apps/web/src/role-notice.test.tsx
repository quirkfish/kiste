// `RoleNotice` (#189): der ruhige Hinweis für Betrachter und Kommentatoren, nichts für alle anderen und beim Laden.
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

/** Rendert den Hinweis und wartet, bis `me` und (ohne Sperre) die Projektliste geladen sind. */
async function notice(state: Omit<FakeState, "loggedIn">, ref = "space-boys") {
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

test("Betrachter: nur ansehen", async () => {
  await notice(asRole("viewer"));
  const text = await screen.findByText("In this project you can only view.");
  expect(text.tagName).toBe("P");
  expect(screen.queryByRole("alert")).toBeNull();
});

test("Kommentator: ansehen und kommentieren, auch per Projekt-ID", async () => {
  await notice(asRole("commenter"), "id-space-boys");
  expect(await screen.findByText("In this project you can view and comment.")).toBeTruthy();
});

test.each(["editor", "project_admin"] as const)("%s: kein Hinweis", async (role) => {
  const { container } = await notice(asRole(role));
  expect(container.textContent).toBe("");
});

test("globale Admins: kein Hinweis", async () => {
  const { container } = await notice({ projects: [project("space-boys")] });
  expect(container.textContent).toBe("");
});

test("Ladezustand: kein Hinweis", async () => {
  const { container } = await notice({
    ...asRole("viewer"),
    projectsBlocked: new Promise(() => {}),
  });
  await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
  expect(container.textContent).toBe("");
});

test("auf Deutsch", async () => {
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
