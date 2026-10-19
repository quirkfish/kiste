import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";
import MarkdownView from "@/components/asset-detail/markdown-view";
import "./i18n";

afterEach(cleanup);

const EVIL = `# Titel

<script>window.__pwned = 1</script>

<img src="x" onerror="window.__pwned = 2">

<iframe src="https://evil.example"></iframe>

[a](javascript:window.__pwned=3) [b](JAVASCRIPT:window.__pwned=4) [c](  javascript:window.__pwned=5)
[d](data:text/html,<script>1</script>) [e](vbscript:x)

![Pixel](https://tracker.example/pixel.png) ![Lokal](pics/a.png) ![](https://tracker.example/leer.png)

<a href="javascript:window.__pwned=6" onclick="window.__pwned=7">html link</a>
`;

const links = (container: HTMLElement) => [...container.querySelectorAll("a")];

test("rohes HTML erscheint als Text: kein Script, kein Bild mit Handler, kein iframe", () => {
  const { container } = render(<MarkdownView text={EVIL} />);

  expect(container.querySelector("script, img, iframe, object, embed, style, form")).toBeNull();
  expect(container.querySelector("[onerror], [onclick], [onload]")).toBeNull();
  // Der Text des rohen HTMLs ist zu lesen, als Text.
  expect(screen.getByText(/<script>window\.__pwned = 1<\/script>/)).toBeTruthy();
  expect(screen.getByText(/<img src="x" onerror="window\.__pwned = 2">/)).toBeTruthy();
  expect(screen.getByText(/<iframe src="https:\/\/evil\.example"><\/iframe>/)).toBeTruthy();
  expect(screen.getByRole("heading", { name: "Titel", level: 1 })).toBeTruthy();
});

test("kein Link führt zu einem Skript- oder Daten-Schema; was kein sicherer Link ist, bleibt Text", () => {
  const { container } = render(<MarkdownView text={EVIL} />);

  for (const link of links(container)) {
    expect(link.getAttribute("href"), link.textContent ?? "").toMatch(/^https?:\/\//);
  }
  for (const text of ["a", "b", "c", "d", "e"]) {
    expect(screen.queryByRole("link", { name: text }), text).toBeNull();
    expect(screen.getByText(text, { selector: "span" }), text).toBeTruthy();
  }
});

test("Bilder laden nie: weder von fremden Hosts noch relativ; es bleibt Text, bei Web-Adressen ein Link", () => {
  const { container } = render(<MarkdownView text={EVIL} />);

  expect(container.querySelector("img")).toBeNull();
  // Mit Alternativtext als Link, den man bewusst anklicken kann; ohne ihn erklärt ein Hinweis.
  const pixel = screen.getByRole("link", { name: "Pixel" });
  expect(pixel.getAttribute("href")).toBe("https://tracker.example/pixel.png");
  expect(pixel.getAttribute("title")).toBe(
    "External image, not loaded: https://tracker.example/pixel.png",
  );
  expect(screen.getByRole("link", { name: "Image not shown" }).getAttribute("href")).toBe(
    "https://tracker.example/leer.png",
  );
  // Relativ gibt es nichts, wohin ein Link führen könnte: nur der Alternativtext.
  expect(screen.getByText("Lokal", { selector: "span" })).toBeTruthy();
  expect(screen.queryByRole("link", { name: "Lokal" })).toBeNull();
});

test("Web-Links öffnen in einem neuen Tab ohne Referrer und ohne Zugriff auf die Seite", () => {
  render(
    <MarkdownView
      text={"[Doku](https://example.com/doku) <https://auto.example> www.example.org"}
    />,
  );

  for (const name of ["Doku", "https://auto.example", "www.example.org"]) {
    const link = screen.getByRole("link", { name });
    expect(link.getAttribute("target"), name).toBe("_blank");
    expect(link.getAttribute("rel"), name).toBe("noopener noreferrer nofollow");
    expect(link.getAttribute("referrerpolicy"), name).toBe("no-referrer");
  }
});

test("mailto-Links öffnen kein neues Fenster", () => {
  render(<MarkdownView text="[Team](mailto:team@example.com)" />);
  const link = screen.getByRole("link", { name: "Team" });
  expect(link.getAttribute("href")).toBe("mailto:team@example.com");
  expect(link.getAttribute("target")).toBeNull();
  expect(link.getAttribute("rel")).toContain("noopener");
});

test("GFM: Tabellen, Aufgabenlisten und Durchgestrichenes", () => {
  const { container } = render(
    <MarkdownView
      text={"| A | B |\n| - | - |\n| 1 | 2 |\n\n- [x] fertig\n- [ ] offen\n\n~~alt~~\n"}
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
  expect(container.querySelector("del")?.textContent).toBe("alt");
});

test("Überschriften, Listen, Zitate und Code werden zu den passenden Elementen", () => {
  const { container } = render(
    <MarkdownView
      text={"## Zwei\n\n1. eins\n2. zwei\n\n> Zitat\n\n`inline`\n\n```\nblock\n```\n"}
    />,
  );
  expect(screen.getByRole("heading", { name: "Zwei", level: 2 })).toBeTruthy();
  expect(container.querySelectorAll("ol > li")).toHaveLength(2);
  expect(container.querySelector("blockquote")?.textContent).toContain("Zitat");
  expect(container.querySelector("pre code")?.textContent).toBe("block\n");
  expect(screen.getByText("inline").tagName).toBe("CODE");
});

test("die schlichte Variante hat keine Karte; der Textbetrachter behält sie und kennt keine Erwähnungen", () => {
  const card = render(<MarkdownView text="Hallo @rainer" />).container;
  expect(card.firstElementChild?.className).toContain("rounded-xl");
  expect(card.firstElementChild?.className).toContain("border");
  expect(card.querySelector(".mention")).toBeNull();
  cleanup();

  const compact = render(<MarkdownView compact text="Hallo @rainer" />).container;
  expect(compact.firstElementChild?.className).toContain("markdown-compact");
  expect(compact.firstElementChild?.className).not.toContain("border");
  expect(compact.firstElementChild?.className).not.toContain("bg-card");
});

test("schlicht: dieselben Schutzmaßnahmen wie in der Karte, Überschriften nur als fetter Text", () => {
  const { container } = render(<MarkdownView compact text={EVIL} />);

  expect(container.querySelector("script, img, iframe, object, embed, style, form")).toBeNull();
  expect(container.querySelector("[onerror], [onclick], [onload]")).toBeNull();
  expect(screen.getByText(/<script>window\.__pwned = 1<\/script>/)).toBeTruthy();
  for (const link of links(container)) {
    expect(link.getAttribute("href"), link.textContent ?? "").toMatch(/^https?:\/\//);
  }
  expect(screen.queryByRole("link", { name: "a" })).toBeNull();
  expect(screen.getByRole("link", { name: "Pixel" }).getAttribute("title")).toContain("not loaded");
  // Eine Überschrift gliedert die Seite nicht: kein h1 im Kommentar, sondern ein fetter Absatz.
  expect(screen.queryByRole("heading")).toBeNull();
  expect(screen.getByText("Titel").tagName).toBe("P");
  expect(screen.getByText("Titel").className).toContain("font-semibold");
});

test("schlicht: @handle ist hervorgehobener Text, kein Link, und nur im Fließtext", () => {
  const text = [
    "@rainer und @Comfy-Bot, **@anna**",
    "mail@host.de, a@b, @@x, @-y",
    "`@code` und [@link](https://example.com) und ![@bild](https://tracker.example/p.png)",
    "```\n@block\n```",
  ].join("\n\n");
  const { container } = render(<MarkdownView compact text={text} />);

  const marked = [...container.querySelectorAll(".mention")];
  expect(marked.map((el) => el.textContent)).toEqual(["@rainer", "@Comfy-Bot", "@anna"]);
  for (const el of marked) {
    expect(el.tagName).toBe("SPAN");
    expect(el.closest("a")).toBeNull();
    expect(el.children).toHaveLength(0); // nur Text, keine weiteren Elemente
    expect(el.getAttributeNames()).toEqual(["class"]);
  }
  // In Fett bleibt die Erwähnung hervorgehoben.
  expect(marked[2]?.closest("strong")).toBeTruthy();
});

test("schlicht: mit `mentions` sind nur die vom Server erkannten Handles hervorgehoben, ohne Groß/klein", () => {
  const { container } = render(
    <MarkdownView compact text="@rainer @Anna @niemand @rainer" mentions={["rainer", "anna"]} />,
  );
  expect([...container.querySelectorAll(".mention")].map((el) => el.textContent)).toEqual([
    "@rainer",
    "@Anna",
    "@rainer",
  ]);
  cleanup();

  // Eine leere Liste heißt: keine Erwähnung erkannt.
  const none = render(<MarkdownView compact text="@rainer" mentions={[]} />).container;
  expect(none.querySelector(".mention")).toBeNull();
  expect(none.textContent).toBe("@rainer");
});
