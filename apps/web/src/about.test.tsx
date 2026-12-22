// Source link and version (ADR 0029, amendment 2026-12-22): in the user menu, and at the foot of the pages without it.
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";
import pkg from "../package.json" with { type: "json" };
import { fakeServer, renderApp } from "./test-utils";

afterEach(cleanup);

const REPO = "https://github.com/quirkfish/kiste";

/** A new tab, and no `Referer`: the address of a guest page contains its token (ADR 0019). */
function expectExternal(link: HTMLElement, href: string) {
  expect(link.getAttribute("href")).toBe(href);
  expect(link.getAttribute("target")).toBe("_blank");
  expect(link.getAttribute("rel")).toContain("noreferrer");
}

test("the user menu ends with the repository and the running version with its release notes, also for non-admins", async () => {
  fakeServer({ loggedIn: true, me: { isAdmin: false } });
  renderApp("/");
  fireEvent.keyDown(await screen.findByRole("button", { name: "User menu" }), { key: "Enter" });

  const version = `Version ${pkg.version}`;
  expectExternal(await screen.findByRole("menuitem", { name: "GitHub" }), REPO);
  expectExternal(
    screen.getByRole("menuitem", { name: version }),
    `${REPO}/releases/tag/v${pkg.version}`,
  );
  const items = screen.getAllByRole("menuitem").map((item) => item.textContent);
  expect(items.slice(-2)).toEqual(["GitHub", version]);
});

test("the sign-in page shows the brand and the source link, but not the version", async () => {
  fakeServer({ loggedIn: false });
  renderApp("/login");

  await screen.findByRole("heading", { name: "Sign in", level: 1 });
  expect(screen.getByText("Agents deliver, humans decide.")).toBeTruthy();
  expectExternal(screen.getByRole("link", { name: "Source code" }), REPO);
  expect(document.body.textContent).not.toContain(pkg.version);
});

test("an invalid guest link has the source link, too", async () => {
  fakeServer({ loggedIn: false });
  renderApp("/s/unknown");
  await waitFor(() => expectExternal(screen.getByRole("link", { name: "Source code" }), REPO));
});
