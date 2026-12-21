import type { VersionFile } from "@quirkfish/kiste-api";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import TextViewer from "@/components/asset-detail/viewers/text-viewer";
import { HIGHLIGHT_MAX_CHARS, MARKDOWN_MAX_CHARS, MAX_LINES } from "@/lib/text-lines";
import { TEXT_LIMIT } from "@/lib/text-source";
import { hit, version } from "./test-utils";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const ASSET = hit("moonbase", "Notes", { type: "text" });

/** The server's reply for the file. */
type Served = { body: string | Uint8Array; status?: number };
function serve(...replies: Served[]) {
  const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => {
    const reply = replies.shift() ?? replies.at(-1);
    if (!reply) throw new Error("unexpected request");
    if (reply.status && reply.status >= 400) {
      return Response.json(
        { error: { code: "not_found", message: "x" } },
        { status: reply.status },
      );
    }
    return new Response(reply.body as BodyInit, { status: reply.status ?? 200 });
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

function show(
  path: string,
  {
    size = 100,
    mime = "text/plain",
    asset = ASSET,
  }: { size?: number; mime?: string; asset?: typeof ASSET } = {},
) {
  const file: VersionFile = { path, sha256: `${path}`.padEnd(64, "0"), role: "main", size, mime };
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <TextViewer asset={asset} version={version(asset.id, 1, { files: [file] })} />
    </QueryClientProvider>,
  );
}

const button = (name: string) => screen.getByRole("button", { name });
const lines = () =>
  [...document.querySelectorAll(".code-line")].map((line) => line.textContent?.replace(/\n$/, ""));

beforeEach(() => {
  vi.stubGlobal("navigator", { clipboard: { writeText: vi.fn().mockResolvedValue(undefined) } });
});

test("shows a text file line by line with the line count; prose wraps", async () => {
  const fetchMock = serve({ body: "First line\n\nThird line\n" });
  show("notes.txt", { size: 25 });

  expect(await screen.findByRole("region", { name: "Text viewer" })).toBeTruthy();
  expect(lines()).toEqual(["First line", "", "Third line"]);
  expect(screen.getByText("3 lines")).toBeTruthy();
  expect(screen.getByRole("region", { name: "Content of notes.txt" })).toBeTruthy();
  expect(button("Wrap lines").getAttribute("aria-pressed")).toBe("true");
  // A small file comes whole, without a range request, from the version's address.
  expect(fetchMock).toHaveBeenCalledTimes(1);
  const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
  expect(url).toBe(`/api/v1/assets/${ASSET.id}/versions/1/files/notes.txt`);
  expect(init.headers).toBeUndefined();
  // No notice, nothing cut off.
  expect(screen.queryByRole("link", { name: "Download" })).toBeNull();
});

test("source code does not wrap; the toggle switches and shows its state", async () => {
  serve({ body: "key: value\n" });
  show("ci.yaml");
  await screen.findByRole("region", { name: "Text viewer" });

  const wrap = button("Wrap lines");
  expect(wrap.getAttribute("aria-pressed")).toBe("false");
  const pre = () => document.querySelector("pre") as HTMLElement;
  expect(pre().className).toContain("whitespace-pre");
  expect(pre().className).not.toContain("whitespace-pre-wrap");

  fireEvent.click(wrap);
  expect(wrap.getAttribute("aria-pressed")).toBe("true");
  expect(pre().className).toContain("whitespace-pre-wrap");
});

test("copy puts the text on the clipboard and announces it", async () => {
  serve({ body: "a\nb\n" });
  show("notes.txt");
  await screen.findByRole("region", { name: "Text viewer" });

  fireEvent.click(button("Copy text"));
  await waitFor(() => expect(button("Copied")).toBeTruthy());
  expect(navigator.clipboard.writeText).toHaveBeenCalledWith("a\nb\n");
  expect(screen.getByRole("status").textContent).toBe("Copied");
});

test("single-line JSON is indented; copy yields the indented text", async () => {
  serve({ body: `{"a":[1,2],"seed":12345678901234567890}` });
  show("config.json", { mime: "application/json" });

  await screen.findByRole("region", { name: "Text viewer" });
  expect(lines()).toEqual([
    "{",
    `  "a": [`,
    "    1,",
    "    2",
    "  ],",
    `  "seed": 12345678901234567890`,
    "}",
  ]);
  expect(screen.getByText("7 lines")).toBeTruthy();
  fireEvent.click(button("Copy text"));
  await waitFor(() => expect(navigator.clipboard.writeText).toHaveBeenCalled());
  expect(vi.mocked(navigator.clipboard.writeText).mock.calls[0]?.[0]).toBe(lines().join("\n"));
});

test("invalid JSON stays as it is", async () => {
  serve({ body: `{"a":1,}` });
  show("config.json", { mime: "application/json" });
  await screen.findByRole("region", { name: "Text viewer" });
  expect(lines()).toEqual([`{"a":1,}`]);
});

test("a file over 1 MB: only the start via range request, notice with size and download", async () => {
  const fetchMock = serve({ body: "line\n".repeat(1000), status: 206 });
  show("huge.log", { size: 50_000_000 });

  expect(
    await screen.findByText(
      "Only the first 1 MB of this 47.7 MB file are shown. The complete file is available for download.",
    ),
  ).toBeTruthy();
  const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
  expect(init.headers).toEqual({ Range: `bytes=0-${TEXT_LIMIT - 1}` });
  expect(screen.getByRole("link", { name: "Download" }).getAttribute("href")).toBe(
    `/api/v1/assets/${ASSET.id}/versions/1/files/huge.log`,
  );
  expect(lines()).toHaveLength(1000);
});

// 30,000 lines in the document.
// On a slow runner (all files in parallel) this takes several seconds, hence a generous timeout; the default 5 s stay
// for all other tests.
test("more lines than the limit: only the first ones, notice with download", async () => {
  serve({ body: "x\n".repeat(MAX_LINES + 5) });
  show("many.txt", { size: 2 * (MAX_LINES + 5) });

  expect(await screen.findByText(/^Only the first 30,000 lines are shown\./)).toBeTruthy();
  expect(lines()).toHaveLength(MAX_LINES);
  expect(screen.getByText("30,000 lines")).toBeTruthy();
  expect(screen.getByRole("link", { name: "Download" })).toBeTruthy();
}, 30_000);

test("an empty file says so instead of showing a blank area", async () => {
  serve({ body: "" });
  show("empty.txt", { size: 0 });
  expect(await screen.findByText("This file is empty.")).toBeTruthy();
  expect(lines()).toEqual([]);
});

test("Markdown appears rendered and can be switched to source", async () => {
  serve({ body: "# Title\n\nText with **emphasis**.\n" });
  show("notes.md", { mime: "text/markdown" });

  expect(await screen.findByRole("heading", { name: "Title", level: 1 })).toBeTruthy();
  const source = button("Source");
  expect(source.getAttribute("aria-pressed")).toBe("false");
  // Wrapping and line count only apply to the source view.
  expect((button("Wrap lines") as HTMLButtonElement).disabled).toBe(true);
  expect(screen.queryByText(/lines?$/)).toBeNull();

  fireEvent.click(source);
  expect(source.getAttribute("aria-pressed")).toBe("true");
  expect(screen.queryByRole("heading", { name: "Title" })).toBeNull();
  expect(lines()).toEqual(["# Title", "", "Text with **emphasis**."]);
  expect(screen.getByText("3 lines")).toBeTruthy();
  expect((button("Wrap lines") as HTMLButtonElement).disabled).toBe(false);

  fireEvent.click(source);
  expect(screen.getByRole("heading", { name: "Title" })).toBeTruthy();
});

test("Markdown with script and handler runs nothing and shows it as text", async () => {
  const pwned = vi.fn();
  vi.stubGlobal("pwned", pwned);
  serve({
    body: `# Hello\n\n<script>pwned("script")</script>\n\n<img src=x onerror="pwned('onerror')">\n`,
  });
  const { container } = show("notes.md", { mime: "text/markdown" });

  expect(await screen.findByRole("heading", { name: "Hello" })).toBeTruthy();
  expect(container.querySelector("script, img, [onerror]")).toBeNull();
  expect(screen.getByText(/<script>pwned\("script"\)<\/script>/)).toBeTruthy();
  expect(pwned).not.toHaveBeenCalled();
});

// Over 128 KB of text in the document.
// On a slow runner (all files in parallel) this takes several seconds, hence a generous timeout; the default 5 s stay
// for all other tests.
test("very large Markdown is not rendered but shown as source, with a notice", async () => {
  // The limit counts characters: a few long lines suffice, which keeps the test light.
  const row = `${"text ".repeat(Math.ceil(MARKDOWN_MAX_CHARS / 5 / 100))}\n`;
  serve({ body: `# Large\n${row.repeat(100)}` });
  show("big.md", { size: MARKDOWN_MAX_CHARS + 100, mime: "text/markdown" });

  expect(await screen.findByText("Large Markdown files are shown as source.")).toBeTruthy();
  expect(screen.queryByRole("heading", { name: "Large" })).toBeNull();
  expect(lines()[0]).toBe("# Large");
  const source = button("Source") as HTMLButtonElement;
  expect(source.disabled).toBe(true);
  expect(source.getAttribute("aria-pressed")).toBe("true");
}, 30_000);

test("Godot scene: highlighted even if the server only has a generic MIME type", async () => {
  serve({ body: `[gd_scene load_steps=2 format=3]\n\n[node name="A" type="Node3D"]\n` });
  show("level.tscn", { mime: "application/octet-stream" });

  const keyword = await screen.findByText("gd_scene", { selector: ".code-token" });
  expect(keyword.style.getPropertyValue("--shiki-light")).toBe("#D73A49");
  expect(keyword.style.getPropertyValue("--shiki-dark")).toBe("#F97583");
  expect(lines()).toEqual([
    `[gd_scene load_steps=2 format=3]`,
    "",
    `[node name="A" type="Node3D"]`,
  ]);
});

// Over 256 KB of text in the document.
// On a slow runner (all files in parallel) this takes several seconds, hence a generous timeout; the default 5 s stay
// for all other tests.
test("very large text files are not highlighted; a notice says so", async () => {
  // The limit counts characters: a few long lines suffice; the line-limit test already builds 30,000 lines.
  const rows = 300;
  const body = `key: ${"value ".repeat(Math.ceil(HIGHLIGHT_MAX_CHARS / 6 / rows))}\n`.repeat(rows);
  serve({ body });
  show("big.yaml", { size: body.length });

  expect(await screen.findByText("No syntax highlighting for large files.")).toBeTruthy();
  expect(body.length).toBeGreaterThan(HIGHLIGHT_MAX_CHARS);
  expect(lines()).toHaveLength(rows);
  expect(document.querySelector(".code-token")).toBeNull();
}, 30_000);

test("a binary file that counts as text shows the file info instead of garbage", async () => {
  serve({ body: new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0, 0, 0, 1, 2, 3]) });
  show("data.dat", { mime: "application/octet-stream" });

  expect(await screen.findByText("No preview for this file type yet.")).toBeTruthy();
  expect(screen.getByRole("link", { name: "Download" })).toBeTruthy();
  expect(document.querySelector(".code-line")).toBeNull();
});

test("if loading fails, the error appears with retry; then the text", async () => {
  serve({ body: "", status: 404 }, { body: "Here I am\n" });
  show("notes.txt");

  const alert = await screen.findByRole("alert");
  expect(within(alert).getByText("Not found")).toBeTruthy();
  fireEvent.click(within(alert).getByRole("button", { name: "Try again" }));
  await waitFor(() => expect(lines()).toEqual(["Here I am"]));
});

test("lines with CRLF and CR are ordinary lines, the numbers count by the text", async () => {
  serve({ body: "a\r\nb\rc\n" });
  show("notes.txt");
  await screen.findByRole("region", { name: "Text viewer" });
  expect(lines()).toEqual(["a", "b", "c"]);
  expect(document.querySelector("pre")?.getAttribute("style")).toContain("--digits: 1");
});

test("the text is always text in the document: angle brackets in files stay visible and inert", async () => {
  serve({ body: `<script>window.pwned = 1</script>\n<img src=x onerror="window.pwned = 2">\n` });
  const { container } = show("page.txt", { mime: "text/html" });

  await screen.findByRole("region", { name: "Text viewer" });
  expect(container.querySelector("script, img")).toBeNull();
  expect(lines()).toEqual([
    "<script>window.pwned = 1</script>",
    `<img src=x onerror="window.pwned = 2">`,
  ]);
});
