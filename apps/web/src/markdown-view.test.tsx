import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import i18n from "i18next";
import { afterEach, expect, test, vi } from "vitest";
import MarkdownView from "@/components/asset-detail/markdown-view";
import "./i18n";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  Reflect.deleteProperty(Element.prototype, "scrollIntoView");
});

/** jsdom lacks `scrollIntoView`; the target of a jump ends up in the returned list. */
function trackScrolling() {
  const scrolled: Element[] = [];
  Element.prototype.scrollIntoView = function (this: Element) {
    scrolled.push(this);
  };
  return scrolled;
}

const EVIL = `# Title

<script>window.__pwned = 1</script>

<img src="x" onerror="window.__pwned = 2">

<iframe src="https://evil.example"></iframe>

[a](javascript:window.__pwned=3) [b](JAVASCRIPT:window.__pwned=4) [c](  javascript:window.__pwned=5)
[d](data:text/html,<script>1</script>) [e](vbscript:x)

![Pixel](https://tracker.example/pixel.png) ![Local](pics/a.png) ![](https://tracker.example/empty.png)

<a href="javascript:window.__pwned=6" onclick="window.__pwned=7">html link</a>
`;

const links = (container: HTMLElement) => [...container.querySelectorAll("a")];

test("raw HTML appears as text: no script, no image with a handler, no iframe", () => {
  const { container } = render(<MarkdownView text={EVIL} />);

  expect(container.querySelector("script, img, iframe, object, embed, style, form")).toBeNull();
  expect(container.querySelector("[onerror], [onclick], [onload]")).toBeNull();
  // The raw HTML is readable, as text.
  expect(screen.getByText(/<script>window\.__pwned = 1<\/script>/)).toBeTruthy();
  expect(screen.getByText(/<img src="x" onerror="window\.__pwned = 2">/)).toBeTruthy();
  expect(screen.getByText(/<iframe src="https:\/\/evil\.example"><\/iframe>/)).toBeTruthy();
  expect(screen.getByRole("heading", { name: "Title", level: 1 })).toBeTruthy();
});

test("no link leads to a script or data scheme; what is not a safe link stays text", () => {
  const { container } = render(<MarkdownView text={EVIL} />);

  for (const link of links(container)) {
    expect(link.getAttribute("href"), link.textContent ?? "").toMatch(/^https?:\/\//);
  }
  for (const text of ["a", "b", "c", "d", "e"]) {
    expect(screen.queryByRole("link", { name: text }), text).toBeNull();
    expect(screen.getByText(text, { selector: "span" }), text).toBeTruthy();
  }
});

test("images never load: neither from other hosts nor relative; they stay text, a link for web addresses", () => {
  const { container } = render(<MarkdownView text={EVIL} />);

  expect(container.querySelector("img")).toBeNull();
  // With alt text as a link one can click deliberately; without it, a hint explains.
  const pixel = screen.getByRole("link", { name: "Pixel" });
  expect(pixel.getAttribute("href")).toBe("https://tracker.example/pixel.png");
  expect(pixel.getAttribute("title")).toBe(
    "External image, not loaded: https://tracker.example/pixel.png",
  );
  expect(screen.getByRole("link", { name: "Image not shown" }).getAttribute("href")).toBe(
    "https://tracker.example/empty.png",
  );
  // A relative path has nowhere a link could lead: only the alt text.
  expect(screen.getByText("Local", { selector: "span" })).toBeTruthy();
  expect(screen.queryByRole("link", { name: "Local" })).toBeNull();
});

test("web links open in a new tab without referrer and without access to the page", () => {
  render(
    <MarkdownView
      text={"[Docs](https://example.com/docs) <https://auto.example> www.example.org"}
    />,
  );

  for (const name of ["Docs", "https://auto.example", "www.example.org"]) {
    const link = screen.getByRole("link", { name });
    expect(link.getAttribute("target"), name).toBe("_blank");
    expect(link.getAttribute("rel"), name).toBe("noopener noreferrer nofollow");
    expect(link.getAttribute("referrerpolicy"), name).toBe("no-referrer");
  }
});

test("mailto links do not open a new window", () => {
  render(<MarkdownView text="[Team](mailto:team@example.com)" />);
  const link = screen.getByRole("link", { name: "Team" });
  expect(link.getAttribute("href")).toBe("mailto:team@example.com");
  expect(link.getAttribute("target")).toBeNull();
  expect(link.getAttribute("rel")).toContain("noopener");
});

test("GFM: tables, task lists and strikethrough", () => {
  const { container } = render(
    <MarkdownView
      text={"| A | B |\n| - | - |\n| 1 | 2 |\n\n- [x] done\n- [ ] open\n\n~~old~~\n"}
    />,
  );
  expect(screen.getByRole("table")).toBeTruthy();
  expect(screen.getByRole("columnheader", { name: "A" })).toBeTruthy();
  expect(screen.getByRole("cell", { name: "2" })).toBeTruthy();
  const boxes = [...container.querySelectorAll<HTMLInputElement>("input[type=checkbox]")];
  expect(boxes.map((box) => [box.checked, box.disabled])).toEqual([
    [true, true],
    [false, true],
  ]);
  expect(container.querySelector("del")?.textContent).toBe("old");
});

test("headings, lists, quotes and code become the matching elements", () => {
  const { container } = render(
    <MarkdownView text={"## Two\n\n1. one\n2. two\n\n> Quote\n\n`inline`\n\n```\nblock\n```\n"} />,
  );
  expect(screen.getByRole("heading", { name: "Two", level: 2 })).toBeTruthy();
  expect(container.querySelectorAll("ol > li")).toHaveLength(2);
  expect(container.querySelector("blockquote")?.textContent).toContain("Quote");
  expect(container.querySelector("pre code")?.textContent).toBe("block\n");
  expect(screen.getByText("inline").tagName).toBe("CODE");
});

test("the compact variant has no card; the text viewer keeps it and knows no mentions", () => {
  const card = render(<MarkdownView text="Hello @alex" />).container;
  expect(card.firstElementChild?.className).toContain("rounded-xl");
  expect(card.firstElementChild?.className).toContain("border");
  expect(card.querySelector(".mention")).toBeNull();
  cleanup();

  const compact = render(<MarkdownView compact text="Hello @alex" />).container;
  expect(compact.firstElementChild?.className).toContain("markdown-compact");
  expect(compact.firstElementChild?.className).not.toContain("border");
  expect(compact.firstElementChild?.className).not.toContain("bg-card");
});

test("compact: the same protections as in the card, headings only as bold text", () => {
  const { container } = render(<MarkdownView compact text={EVIL} />);

  expect(container.querySelector("script, img, iframe, object, embed, style, form")).toBeNull();
  expect(container.querySelector("[onerror], [onclick], [onload]")).toBeNull();
  expect(screen.getByText(/<script>window\.__pwned = 1<\/script>/)).toBeTruthy();
  for (const link of links(container)) {
    expect(link.getAttribute("href"), link.textContent ?? "").toMatch(/^https?:\/\//);
  }
  expect(screen.queryByRole("link", { name: "a" })).toBeNull();
  expect(screen.getByRole("link", { name: "Pixel" }).getAttribute("title")).toContain("not loaded");
  // A heading does not structure the page: no h1 in a comment, but a bold paragraph.
  expect(screen.queryByRole("heading")).toBeNull();
  expect(screen.getByText("Title").tagName).toBe("P");
  expect(screen.getByText("Title").className).toContain("font-semibold");
});

test("compact: @handle is highlighted text, not a link, and only in running text", () => {
  const text = [
    "@alex and @Comfy-Bot, **@anna**",
    "mail@host.example, a@b, @@x, @-y",
    "`@code` and [@link](https://example.com) and ![@image](https://tracker.example/p.png)",
    "```\n@block\n```",
  ].join("\n\n");
  const { container } = render(<MarkdownView compact text={text} />);

  const marked = [...container.querySelectorAll(".mention")];
  expect(marked.map((el) => el.textContent)).toEqual(["@alex", "@Comfy-Bot", "@anna"]);
  for (const el of marked) {
    expect(el.tagName).toBe("SPAN");
    expect(el.closest("a")).toBeNull();
    expect(el.children).toHaveLength(0); // text only, no further elements
    expect(el.getAttributeNames()).toEqual(["class"]);
  }
  // Inside bold the mention stays highlighted.
  expect(marked[2]?.closest("strong")).toBeTruthy();
});

test("compact: with `mentions` only the handles recognized by the server are highlighted, case-insensitively", () => {
  const { container } = render(
    <MarkdownView compact text="@alex @Anna @nobody @alex" mentions={["alex", "anna"]} />,
  );
  expect([...container.querySelectorAll(".mention")].map((el) => el.textContent)).toEqual([
    "@alex",
    "@Anna",
    "@alex",
  ]);
  cleanup();

  // An empty list means: no mention recognized.
  const none = render(<MarkdownView compact text="@alex" mentions={[]} />).container;
  expect(none.querySelector(".mention")).toBeNull();
  expect(none.textContent).toBe("@alex");
});

test("an image inside a link: a single link to the target, no <a> inside <a>; the alt text stays", () => {
  // React reports a nested <a> (validateDOMNesting) on the console.
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  const text =
    "[![Logo](https://tracker.example/logo.png)](https://example.com/target) and [![](pics/a.png)](https://example.com/b)";
  for (const compact of [false, true]) {
    const { container } = render(<MarkdownView compact={compact} text={text} />);
    const anchors = links(container);
    expect(anchors.map((a) => a.getAttribute("href"))).toEqual([
      "https://example.com/target",
      "https://example.com/b",
    ]);
    expect(container.querySelector("a a")).toBeNull();
    // The image never loads; its alt text (or the hint) is the link text.
    expect(container.querySelector("img")).toBeNull();
    expect(anchors[0]?.textContent).toBe("Logo");
    expect(anchors[1]?.textContent).toBe("Image not shown");
    expect(screen.getByRole("link", { name: "Logo" }).getAttribute("target")).toBe("_blank");
    cleanup();
  }
  expect(log).not.toHaveBeenCalled();
});

test("an image inside an in-page link: likewise a single link, no <a> inside <a>", () => {
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  const text =
    "[![badge](https://tracker.example/badge.svg)](#install) and [![](https://tracker.example/b.svg)](#install)\n\n## Install\n";
  for (const compact of [false, true]) {
    const { container } = render(<MarkdownView compact={compact} text={text} />);
    const anchors = links(container);
    expect(anchors.map((a) => a.getAttribute("href"))).toEqual(["#install", "#install"]);
    expect(container.querySelector("a a")).toBeNull();
    expect(container.querySelector("img")).toBeNull();
    // The image never loads; its alt text (or the hint) is the link text, and the link stays within the page.
    expect(anchors[0]?.textContent).toBe("badge");
    expect(anchors[1]?.textContent).toBe("Image not shown");
    expect(anchors[0]?.getAttribute("target")).toBeNull();
    cleanup();
  }
  expect(log).not.toHaveBeenCalled();
});

test("an image next to a link stays a link of its own; inside an unsafe link it counts on its own again", () => {
  const { container } = render(
    <MarkdownView text="![Pixel](https://tracker.example/p.png) [Target](https://example.com) [![Image](https://tracker.example/q.png)](javascript:x)" />,
  );
  expect(links(container).map((a) => a.getAttribute("href"))).toEqual([
    "https://tracker.example/p.png",
    "https://example.com",
    "https://tracker.example/q.png",
  ]);
  expect(container.querySelector("a a")).toBeNull();
});

// "Größe" is deliberate non-ASCII test data for URL-encoded ids.
const DOC =
  "[To setup](#setup), [Größe](#gr%C3%B6%C3%9Fe), [nowhere](#missing), [empty](#)\n\n# Intro\n\n## Setup\n\n## Setup\n\n## Größe\n";

test("headings get an id (with prefix, duplicates are numbered), but not in a comment", () => {
  const { container } = render(<MarkdownView text={DOC} />);
  expect([...container.querySelectorAll("h1, h2")].map((h) => h.id)).toEqual([
    "user-content-intro",
    "user-content-setup",
    "user-content-setup-1",
    "user-content-größe",
  ]);
  cleanup();

  const compact = render(<MarkdownView compact text={DOC} />).container;
  expect(compact.querySelector("[id]")).toBeNull();
});

test("in-page links jump to the heading, set focus and do not change the address", () => {
  const scrolled = trackScrolling();
  const { container } = render(<MarkdownView text={DOC} />);

  const setup = screen.getByRole("link", { name: "To setup" });
  expect(setup.getAttribute("href")).toBe("#setup");
  // A jump within the document, not an outbound link: no new tab, no referrer protection needed.
  expect(setup.getAttribute("target")).toBeNull();
  const prevented = !fireEvent.click(setup);
  expect(prevented).toBe(true); // the page address (the router) stays untouched
  expect(window.location.hash).toBe("");
  const heading = container.querySelector("#user-content-setup");
  expect(scrolled).toEqual([heading]);
  expect(document.activeElement).toBe(heading);

  // URL-encoded id (umlauts).
  fireEvent.click(screen.getByRole("link", { name: "Größe" }));
  expect(scrolled.at(-1)).toBe(container.querySelector("#user-content-größe"));

  // A target that does not exist does nothing (and does not make the browser jump to the top either).
  const before = scrolled.length;
  expect(fireEvent.click(screen.getByRole("link", { name: "nowhere" }))).toBe(false);
  expect(scrolled).toHaveLength(before);
  // `#` alone is not a target: it stays text.
  expect(screen.queryByRole("link", { name: "empty" })).toBeNull();
  expect(screen.getByText("empty", { selector: "span" })).toBeTruthy();
});

const NOTES =
  "Text with a footnote[^1] and another[^two].\n\n[^1]: The first.\n[^two]: The second.\n";

test("footnotes: the reference jumps to the footnote, the back reference back to the text", () => {
  const scrolled = trackScrolling();
  const { container } = render(<MarkdownView text={NOTES} />);

  const refs = [...container.querySelectorAll<HTMLAnchorElement>("a[data-footnote-ref]")];
  expect(refs.map((a) => [a.textContent, a.getAttribute("href"), a.id])).toEqual([
    ["1", "#user-content-fn-1", "user-content-fnref-1"],
    ["2", "#user-content-fn-two", "user-content-fnref-two"],
  ]);
  const notes = [...container.querySelectorAll("li[id]")];
  expect(notes.map((li) => li.id)).toEqual(["user-content-fn-1", "user-content-fn-two"]);
  expect(notes[0]?.textContent).toContain("The first.");
  // The footnotes section is labeled (for screen readers), and every footnote has a back reference.
  expect(screen.getByRole("heading", { name: "Footnotes", level: 2 })).toBeTruthy();
  const backs = [...container.querySelectorAll<HTMLAnchorElement>("a[data-footnote-backref]")];
  expect(backs.map((a) => [a.getAttribute("href"), a.getAttribute("aria-label")])).toEqual([
    ["#user-content-fnref-1", "Back to reference 1"],
    ["#user-content-fnref-two", "Back to reference 2"],
  ]);
  // All stay within the page.
  for (const link of [...refs, ...backs]) expect(link.getAttribute("target")).toBeNull();

  expect(fireEvent.click(refs[1] as HTMLAnchorElement)).toBe(false);
  expect(scrolled.at(-1)).toBe(notes[1]);
  fireEvent.click(backs[1] as HTMLAnchorElement);
  expect(scrolled.at(-1)).toBe(refs[1]);
  expect(document.activeElement).toBe(refs[1]);
});

test("a footnote's back reference keeps the in-text reference in the tab order; heading and footnote become focusable", () => {
  trackScrolling();
  const { container } = render(<MarkdownView text={`${NOTES}\n## Target\n`} />);
  const ref = container.querySelector("a[data-footnote-ref]") as HTMLAnchorElement;
  const back = container.querySelector("a[data-footnote-backref]") as HTMLAnchorElement;
  const note = container.querySelector("li#user-content-fn-1") as HTMLElement;
  expect(ref.tabIndex).toBe(0);

  // To the footnote: a list item only takes focus with `tabindex="-1"` (programmatically only, not via Tab).
  fireEvent.click(ref);
  expect(note.getAttribute("tabindex")).toBe("-1");
  expect(document.activeElement).toBe(note);
  // Back to the reference: it is already focusable and stays reachable via Tab (no `tabindex="-1"`).
  fireEvent.click(back);
  expect(document.activeElement).toBe(ref);
  expect(ref.hasAttribute("tabindex")).toBe(false);
  expect(ref.tabIndex).toBe(0);
  // Also after going back and forth several times.
  fireEvent.click(ref);
  fireEvent.click(back);
  expect(ref.tabIndex).toBe(0);
});

test("footnotes also jump inside comments; with several comments on the page, each finds its own", () => {
  const scrolled = trackScrolling();
  const { container } = render(
    <>
      <MarkdownView compact text={NOTES} />
      <MarkdownView compact text={NOTES} />
    </>,
  );
  const [first, second] = [...container.querySelectorAll(".markdown")] as [Element, Element];
  // The same ids twice on the page: the jump stays in its own comment.
  const ref = second.querySelector("a[data-footnote-ref]") as HTMLElement;
  fireEvent.click(ref);
  expect(scrolled.at(-1)).toBe(second.querySelector("li#user-content-fn-1"));
  expect(scrolled.at(-1)).not.toBe(first.querySelector("li#user-content-fn-1"));
});

test("footnote labels follow the language", async () => {
  await i18n.changeLanguage("de");
  try {
    const { container } = render(<MarkdownView text={NOTES} />);
    // German labels from de.json.
    expect(screen.getByRole("heading", { name: "Fußnoten", level: 2 })).toBeTruthy();
    expect(container.querySelector("a[data-footnote-backref]")?.getAttribute("aria-label")).toBe(
      "Zurück zu Verweis 1",
    );
  } finally {
    await i18n.changeLanguage("en");
  }
});
