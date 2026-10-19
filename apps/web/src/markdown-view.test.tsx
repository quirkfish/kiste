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

/** jsdom kennt `scrollIntoView` nicht; das Ziel eines Sprungs steht danach in der Liste. */
function trackScrolling() {
  const scrolled: Element[] = [];
  Element.prototype.scrollIntoView = function (this: Element) {
    scrolled.push(this);
  };
  return scrolled;
}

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

test("ein Bild in einem Link: ein einziger Link zum Ziel, kein <a> im <a>; der Alternativtext bleibt", () => {
  // React meldet ein verschachteltes <a> (validateDOMNesting) auf der Konsole.
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  const text =
    "[![Logo](https://tracker.example/logo.png)](https://example.com/ziel) und [![](pics/a.png)](https://example.com/b)";
  for (const compact of [false, true]) {
    const { container } = render(<MarkdownView compact={compact} text={text} />);
    const anchors = links(container);
    expect(anchors.map((a) => a.getAttribute("href"))).toEqual([
      "https://example.com/ziel",
      "https://example.com/b",
    ]);
    expect(container.querySelector("a a")).toBeNull();
    // Das Bild lädt nie; sein Alternativtext (bzw. der Hinweis) ist der Text des Links.
    expect(container.querySelector("img")).toBeNull();
    expect(anchors[0]?.textContent).toBe("Logo");
    expect(anchors[1]?.textContent).toBe("Image not shown");
    expect(screen.getByRole("link", { name: "Logo" }).getAttribute("target")).toBe("_blank");
    cleanup();
  }
  expect(log).not.toHaveBeenCalled();
});

test("ein Bild in einem In-Page-Link: ebenfalls ein einziger Link, kein <a> im <a>", () => {
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  const text =
    "[![badge](https://tracker.example/badge.svg)](#install) und [![](https://tracker.example/b.svg)](#install)\n\n## Install\n";
  for (const compact of [false, true]) {
    const { container } = render(<MarkdownView compact={compact} text={text} />);
    const anchors = links(container);
    expect(anchors.map((a) => a.getAttribute("href"))).toEqual(["#install", "#install"]);
    expect(container.querySelector("a a")).toBeNull();
    expect(container.querySelector("img")).toBeNull();
    // Das Bild lädt nie; sein Alternativtext (bzw. der Hinweis) ist der Text des Links, und der Link bleibt in der Seite.
    expect(anchors[0]?.textContent).toBe("badge");
    expect(anchors[1]?.textContent).toBe("Image not shown");
    expect(anchors[0]?.getAttribute("target")).toBeNull();
    cleanup();
  }
  expect(log).not.toHaveBeenCalled();
});

test("ein Bild neben einem Link bleibt ein eigener Link; in einem unsicheren Link zählt es wieder für sich", () => {
  const { container } = render(
    <MarkdownView text="![Pixel](https://tracker.example/p.png) [Ziel](https://example.com) [![Bild](https://tracker.example/q.png)](javascript:x)" />,
  );
  expect(links(container).map((a) => a.getAttribute("href"))).toEqual([
    "https://tracker.example/p.png",
    "https://example.com",
    "https://tracker.example/q.png",
  ]);
  expect(container.querySelector("a a")).toBeNull();
});

const DOC =
  "[Zum Setup](#setup), [Größe](#gr%C3%B6%C3%9Fe), [nirgends](#gibtsnicht), [leer](#)\n\n# Intro\n\n## Setup\n\n## Setup\n\n## Größe\n";

test("Überschriften bekommen eine Kennung (mit Präfix, gleiche zählen hoch), nicht aber im Kommentar", () => {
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

test("In-Page-Links springen zur Überschrift, setzen den Fokus und ändern die Adresse nicht", () => {
  const scrolled = trackScrolling();
  const { container } = render(<MarkdownView text={DOC} />);

  const setup = screen.getByRole("link", { name: "Zum Setup" });
  expect(setup.getAttribute("href")).toBe("#setup");
  // Ein Sprung im Dokument, kein Verweis nach außen: kein neuer Tab, kein Referrer-Schutz nötig.
  expect(setup.getAttribute("target")).toBeNull();
  const prevented = !fireEvent.click(setup);
  expect(prevented).toBe(true); // die Adresse der Seite (der Router) bleibt unberührt
  expect(window.location.hash).toBe("");
  const heading = container.querySelector("#user-content-setup");
  expect(scrolled).toEqual([heading]);
  expect(document.activeElement).toBe(heading);

  // URL-kodierte Kennung (Umlaute).
  fireEvent.click(screen.getByRole("link", { name: "Größe" }));
  expect(scrolled.at(-1)).toBe(container.querySelector("#user-content-größe"));

  // Ein Ziel, das es nicht gibt, tut nichts (und macht auch keinen Sprung des Browsers an den Seitenanfang).
  const before = scrolled.length;
  expect(fireEvent.click(screen.getByRole("link", { name: "nirgends" }))).toBe(false);
  expect(scrolled).toHaveLength(before);
  // `#` allein ist kein Ziel: Es bleibt Text.
  expect(screen.queryByRole("link", { name: "leer" })).toBeNull();
  expect(screen.getByText("leer", { selector: "span" })).toBeTruthy();
});

const NOTES =
  "Text mit Fußnote[^1] und noch einer[^zwei].\n\n[^1]: Die erste.\n[^zwei]: Die zweite.\n";

test("Fußnoten: Verweis springt zur Fußnote, der Rückverweis zurück zum Text", () => {
  const scrolled = trackScrolling();
  const { container } = render(<MarkdownView text={NOTES} />);

  const refs = [...container.querySelectorAll<HTMLAnchorElement>("a[data-footnote-ref]")];
  expect(refs.map((a) => [a.textContent, a.getAttribute("href"), a.id])).toEqual([
    ["1", "#user-content-fn-1", "user-content-fnref-1"],
    ["2", "#user-content-fn-zwei", "user-content-fnref-zwei"],
  ]);
  const notes = [...container.querySelectorAll("li[id]")];
  expect(notes.map((li) => li.id)).toEqual(["user-content-fn-1", "user-content-fn-zwei"]);
  expect(notes[0]?.textContent).toContain("Die erste.");
  // Der Abschnitt der Fußnoten ist beschriftet (für Screenreader), und jede Fußnote hat einen Rückverweis.
  expect(screen.getByRole("heading", { name: "Footnotes", level: 2 })).toBeTruthy();
  const backs = [...container.querySelectorAll<HTMLAnchorElement>("a[data-footnote-backref]")];
  expect(backs.map((a) => [a.getAttribute("href"), a.getAttribute("aria-label")])).toEqual([
    ["#user-content-fnref-1", "Back to reference 1"],
    ["#user-content-fnref-zwei", "Back to reference 2"],
  ]);
  // Alle bleiben in der Seite.
  for (const link of [...refs, ...backs]) expect(link.getAttribute("target")).toBeNull();

  expect(fireEvent.click(refs[1] as HTMLAnchorElement)).toBe(false);
  expect(scrolled.at(-1)).toBe(notes[1]);
  fireEvent.click(backs[1] as HTMLAnchorElement);
  expect(scrolled.at(-1)).toBe(refs[1]);
  expect(document.activeElement).toBe(refs[1]);
});

test("der Rückverweis einer Fußnote lässt den Verweis im Text in der Tab-Reihenfolge; Überschrift und Fußnote werden fokussierbar", () => {
  trackScrolling();
  const { container } = render(<MarkdownView text={`${NOTES}\n## Ziel\n`} />);
  const ref = container.querySelector("a[data-footnote-ref]") as HTMLAnchorElement;
  const back = container.querySelector("a[data-footnote-backref]") as HTMLAnchorElement;
  const note = container.querySelector("li#user-content-fn-1") as HTMLElement;
  expect(ref.tabIndex).toBe(0);

  // Hin zur Fußnote: Ein Listeneintrag nimmt erst mit `tabindex="-1"` den Fokus (nur programmatisch, nicht per Tab).
  fireEvent.click(ref);
  expect(note.getAttribute("tabindex")).toBe("-1");
  expect(document.activeElement).toBe(note);
  // Zurück zum Verweis: Er ist schon fokussierbar und bleibt es auch per Tab (kein `tabindex="-1"`).
  fireEvent.click(back);
  expect(document.activeElement).toBe(ref);
  expect(ref.hasAttribute("tabindex")).toBe(false);
  expect(ref.tabIndex).toBe(0);
  // Auch nach mehrfachem Hin und Her.
  fireEvent.click(ref);
  fireEvent.click(back);
  expect(ref.tabIndex).toBe(0);
});

test("Fußnoten sind auch im Kommentar sprungfähig, mit mehreren Kommentaren auf der Seite findet jeder seine eigene", () => {
  const scrolled = trackScrolling();
  const { container } = render(
    <>
      <MarkdownView compact text={NOTES} />
      <MarkdownView compact text={NOTES} />
    </>,
  );
  const [first, second] = [...container.querySelectorAll(".markdown")] as [Element, Element];
  // Dieselben Kennungen zweimal auf der Seite: Der Sprung bleibt im eigenen Kommentar.
  const ref = second.querySelector("a[data-footnote-ref]") as HTMLElement;
  fireEvent.click(ref);
  expect(scrolled.at(-1)).toBe(second.querySelector("li#user-content-fn-1"));
  expect(scrolled.at(-1)).not.toBe(first.querySelector("li#user-content-fn-1"));
});

test("Fußnoten-Beschriftungen folgen der Sprache", async () => {
  await i18n.changeLanguage("de");
  try {
    const { container } = render(<MarkdownView text={NOTES} />);
    expect(screen.getByRole("heading", { name: "Fußnoten", level: 2 })).toBeTruthy();
    expect(container.querySelector("a[data-footnote-backref]")?.getAttribute("aria-label")).toBe(
      "Zurück zu Verweis 1",
    );
  } finally {
    await i18n.changeLanguage("en");
  }
});
