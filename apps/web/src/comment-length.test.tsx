// #28: long comments are shortened until "Show more", and deeply nested Markdown is rendered flat.
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";
import MarkdownView from "@/components/asset-detail/markdown-view";
import { CommentBody } from "@/components/comments/comment-body";
import {
  COMMENT_MARKDOWN_MAX_CHARS,
  COMMENT_PREVIEW_CHARS,
  COMMENT_PREVIEW_LINES,
  commentPreview,
} from "@/lib/comment-preview";
import { MAX_MARKDOWN_DEPTH } from "@/lib/markdown-depth";
import "./i18n";

afterEach(cleanup);

test("commentPreview: short comments stay whole; long ones end at a line break or the limit with …", () => {
  expect(commentPreview("Too dark")).toBeUndefined();
  expect(commentPreview("x".repeat(COMMENT_PREVIEW_CHARS))).toBeUndefined();
  const lines = Array.from({ length: COMMENT_PREVIEW_LINES + 5 }, (_, i) => `line ${i}`).join("\n");
  const byLines = commentPreview(lines);
  expect(byLines?.endsWith("line 19 …")).toBe(true);
  expect(commentPreview(Array(COMMENT_PREVIEW_LINES).fill("a").join("\n"))).toBeUndefined();
  const long = `${"word ".repeat(250)}\n${"more ".repeat(200)}`;
  expect(commentPreview(long)).toBe(`${"word ".repeat(250).trimEnd()} …`);
  expect(commentPreview("y".repeat(3000))).toBe(`${"y".repeat(COMMENT_PREVIEW_CHARS)} …`);
});

test("a long comment shows its start with Show more, the whole text after a click, and Show less again", async () => {
  const text = `${"start ".repeat(100)}\n\n${"middle ".repeat(300)}\n\nthe end`;
  render(<CommentBody text={text} />);
  const more = screen.getByRole("button", { name: "Show more" });
  expect(more.getAttribute("aria-expanded")).toBe("false");
  await screen.findByText(/start start/);
  expect(screen.queryByText("the end")).toBeNull();
  fireEvent.click(more);
  expect(await screen.findByText("the end")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Show less" }));
  expect(screen.queryByText("the end")).toBeNull();
});

test("a short comment has no button", async () => {
  render(<CommentBody text="**Too** dark" />);
  await screen.findByText("Too");
  expect(screen.queryByRole("button")).toBeNull();
});

test("nesting deeper than MAX_MARKDOWN_DEPTH is shown flat, as text", () => {
  const deep = `${"> ".repeat(200)}deepest`;
  const { container } = render(<MarkdownView compact text={deep} />);
  expect(container.querySelectorAll("blockquote").length).toBeLessThan(MAX_MARKDOWN_DEPTH);
  expect(container.textContent).toContain("deepest");

  cleanup();
  const list = render(<MarkdownView compact text={`${"- ".repeat(100)}leaf`} />).container;
  expect(list.querySelectorAll("ul").length).toBeLessThan(MAX_MARKDOWN_DEPTH);
  expect(list.textContent).toContain("leaf");
  // Every list holds only list items, also where it was cut.
  for (const ul of list.querySelectorAll("ul")) {
    for (const child of ul.children) expect(child.tagName).toBe("LI");
  }
});

test("normal nesting renders as before", () => {
  const { container } = render(
    <MarkdownView compact text={"- one\n  - two\n    - **three**\n\n> quoted"} />,
  );
  expect(container.querySelectorAll("ul")).toHaveLength(3);
  expect(container.querySelector("strong")?.textContent).toBe("three");
  expect(container.querySelector("blockquote")).toBeTruthy();
});

test("a table at the cut-off depth does not carry unlimited nesting in its cells", () => {
  // Quotes up to the cut-off, then a table whose cell holds deeply nested emphasis (review of #66/#71).
  const quotes = "> ".repeat(MAX_MARKDOWN_DEPTH - 2);
  const cell = `${"*a ".repeat(300)}deepest${" a*".repeat(300)}`;
  const text = `${quotes}| h |\n${quotes}| - |\n${quotes}| ${cell} |`;
  const { container } = render(<MarkdownView compact text={text} />);
  const deepest = (node: Element): number =>
    Math.max(0, ...[...node.children].map((child) => 1 + deepest(child)));
  expect(deepest(container)).toBeLessThan(MAX_MARKDOWN_DEPTH + 8);
  expect(container.textContent).toContain("deepest");
});

test("Markdown files are depth-limited too", () => {
  const { container } = render(<MarkdownView text={`${"> ".repeat(200)}deepest`} />);
  expect(container.querySelectorAll("blockquote").length).toBeLessThan(MAX_MARKDOWN_DEPTH);
  expect(container.textContent).toContain("deepest");
});

test("an expanded comment longer than COMMENT_MARKDOWN_MAX_CHARS shows as plain text", async () => {
  const text = `**bold** ${"word ".repeat(COMMENT_MARKDOWN_MAX_CHARS / 5)}the end`;
  const { container } = render(<CommentBody text={text} />);
  await screen.findByText(/bold/);
  expect(container.querySelector("strong")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Show more" }));
  expect(await screen.findByText(/the end/)).toBeTruthy();
  expect(container.querySelector("strong")).toBeNull();
  expect(container.textContent).toContain("**bold**");
});
