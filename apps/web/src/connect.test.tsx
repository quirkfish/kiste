// Connecting an agent (ADR 0038): the card on the start page and the dialog that hands the agent a finished text.
import type { Agent, ApiToken } from "@quirkfish/kiste-api";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";
import { agent, fakeServer, renderApp, secretOf, type } from "./test-utils";

const YEAR = 365 * 24 * 60 * 60 * 1000;
const CLAUDE = agent("claude-code", { name: "Claude Code" });
const ACTIVE = { ...CLAUDE, lastActiveAt: new Date().toISOString() };

afterEach(() => {
  cleanup();
  localStorage.clear();
});

const dialog = () => within(screen.getByRole("dialog"));
const card = () => screen.queryByRole("heading", { name: "Connect your agent" });
const open = async () =>
  fireEvent.click(await screen.findByRole("button", { name: "Connect agent" }));
const next = () => fireEvent.click(dialog().getByRole("button", { name: "Next" }));
const prompt = () => dialog().getByText(/^Connect yourself to Kiste/).textContent ?? "";

test("start page: one text connects Claude Code; the dialog sees the first contact, then the card is gone", async () => {
  const calls = fakeServer({ loggedIn: true, agents: [] });
  const { queryClient } = renderApp("/").options.context;

  await open();
  next();

  await screen.findByRole("dialog", { name: "Give this text to Claude Code" });
  expect(prompt()).toContain(
    `claude mcp add --transport http --scope user kiste ${location.origin}/mcp --header "Authorization: Bearer ${secretOf(1)}"`,
  );
  expect(calls.find((c) => c.route === "POST /agents")?.body).toEqual({
    handle: "claude-code",
    name: "Claude Code",
  });
  const token = calls.find((c) => /^POST \/agents\/.+\/tokens$/.test(c.route))?.body as {
    scopes: string[];
    projects: string[];
    expiresAt: string;
  };
  expect(token.scopes).toEqual(["read", "write", "comment"]);
  expect(token.projects).toEqual([]);
  expect(Date.parse(token.expiresAt) - Date.now()).toBeGreaterThan(YEAR - 60_000);

  // The card stays while the dialog is open, although there is an agent now: it holds the dialog with the token.
  expect(await dialog().findByText("Waiting for Claude Code to get in touch …")).toBeTruthy();
  // The polling itself runs against a real server in e2e/plain-http.spec.ts.
  act(() => {
    queryClient.setQueryData<ApiToken[]>(["tokens", "agent", CLAUDE.id], (tokens) =>
      tokens?.map((item) => ({ ...item, lastUsedAt: new Date().toISOString() })),
    );
  });
  expect(await dialog().findByText("Claude Code is connected")).toBeTruthy();
  expect(dialog().getByText(/^Start a new session in Claude Code/)).toBeTruthy();
  act(() => {
    queryClient.setQueryData<Agent[]>(["agents", "list"], [ACTIVE]);
  });
  fireEvent.click(dialog().getByRole("button", { name: "Done" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(card()).toBeNull();
});

test("closed before the agent got in touch: the card stays, names the agent and connects it again", async () => {
  const calls = fakeServer({ loggedIn: true, agents: [] });
  renderApp("/");
  await open();
  fireEvent.click(dialog().getByRole("radio", { name: "Codex" }));
  next();
  await screen.findByRole("dialog", { name: "Give this text to Codex" });
  fireEvent.click(dialog().getByRole("button", { name: "Close" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

  expect(await screen.findByText(/^Codex has not been in touch yet/)).toBeTruthy();
  await open();
  expect((dialog().getByRole("radio", { name: "Codex" }) as HTMLInputElement).checked).toBe(true);
  next();
  await screen.findByRole("dialog", { name: "Give this text to Codex" });
  expect(calls.filter((c) => c.route === "POST /agents")).toHaveLength(1);
});

test("an attempt that fails halfway can be repeated and continues with the agent it created", async () => {
  let down = true;
  const calls = fakeServer({
    loggedIn: true,
    agents: [],
    intercept: ({ route }) =>
      down && (route === "GET /agents" || route.endsWith("/tokens")) ? "fail" : undefined,
  });
  renderApp("/tokens");
  await open();
  // The list is not there yet: that must not block the button without a word.
  next();
  expect(await dialog().findByRole("alert")).toBeTruthy();
  expect(calls.some((c) => c.route === "POST /agents")).toBe(false);
  down = false;
  next();
  await screen.findByRole("dialog", { name: "Give this text to Claude Code" });
  expect(calls.filter((c) => c.route === "POST /agents")).toHaveLength(1);
});

test("the card is only for admins without a connected agent, and “Not now” hides it for good", async () => {
  fakeServer({ loggedIn: true, agents: [ACTIVE] });
  renderApp("/");
  await screen.findByText("No projects yet");
  await waitFor(() => expect(card()).toBeNull());
  cleanup();

  const calls = fakeServer({ loggedIn: true, me: { isAdmin: false }, agents: [] });
  renderApp("/");
  await screen.findByText("You are not a member of any project yet");
  expect(card()).toBeNull();
  expect(calls.some((c) => c.route === "GET /agents")).toBe(false);
  cleanup();

  fakeServer({ loggedIn: true, agents: [] });
  renderApp("/");
  fireEvent.click(await screen.findByRole("button", { name: "Not now" }));
  expect(card()).toBeNull();
  cleanup();
  renderApp("/");
  await screen.findByText("No projects yet");
  expect(card()).toBeNull();
});

test("an agent that exists gets another access; Codex gets its config section, others the bare facts", async () => {
  const calls = fakeServer({ loggedIn: true, agents: [CLAUDE] });
  renderApp("/admin/agents");
  await open();
  expect(await dialog().findByText(/“Claude Code” already exists/)).toBeTruthy();
  next();
  await screen.findByRole("dialog", { name: "Give this text to Claude Code" });
  expect(dialog().getByText(/run this first: claude mcp remove --scope user kiste$/)).toBeTruthy();
  // An entry of the same name may lead to another Kiste: the agent must not remove that connection on its own.
  const askFirst = /another Kiste that I still use: do not (remove|touch) it, ask me first/;
  expect(prompt()).toMatch(askFirst);
  expect(calls.some((c) => c.route === "POST /agents")).toBe(false);
  expect(calls.some((c) => c.route === `POST /agents/${CLAUDE.id}/tokens`)).toBe(true);
  fireEvent.click(dialog().getByRole("button", { name: "Close" }));

  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  await open();
  fireEvent.click(dialog().getByRole("radio", { name: "Codex" }));
  next();
  await screen.findByRole("dialog", { name: "Give this text to Codex" });
  expect(prompt()).toContain(
    `[mcp_servers.kiste]\nurl = "${location.origin}/mcp"\nhttp_headers = { "Authorization" = "Bearer ${secretOf(2)}" }`,
  );
  expect(prompt()).toMatch(askFirst);
  fireEvent.click(dialog().getByRole("button", { name: "Close" }));

  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  await open();
  fireEvent.click(dialog().getByRole("radio", { name: "Another one" }));
  type("Name in Kiste", "Admin");
  next();
  expect((await dialog().findByRole("alert")).textContent).toMatch(/^No username can be made/);
  type("Name in Kiste", "My Helper");
  expect(dialog().getByText(/you mention it as @my-helper/)).toBeTruthy();
  next();
  await screen.findByRole("dialog", { name: "Give this text to My Helper" });
  expect(prompt()).toContain(
    `${location.origin}/mcp (Streamable HTTP)\nAuthorization: Bearer ${secretOf(3)}`,
  );
  expect(prompt()).toMatch(askFirst);
});

test("“My tokens” sends admins to the agent dialog and tells members whom to ask", async () => {
  fakeServer({ loggedIn: true, agents: [] });
  renderApp("/tokens");
  await open();
  expect(screen.getByRole("dialog", { name: "Connect an agent" })).toBeTruthy();
  cleanup();

  fakeServer({ loggedIn: true, me: { isAdmin: false } });
  renderApp("/tokens");
  expect(await screen.findByText(/ask an admin to connect it as an agent/)).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Connect agent" })).toBeNull();
});
