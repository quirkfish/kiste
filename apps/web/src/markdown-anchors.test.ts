import { expect, test } from "vitest";
import { ANCHOR_PREFIX, findAnchor, headingSlug } from "@/lib/markdown-anchors";

test("Kennung einer Überschrift wie bei GitHub: klein, Satzzeichen weg, Leerzeichen zu Bindestrichen", () => {
  expect(headingSlug("Setup")).toBe("setup");
  expect(headingSlug("  Hello, World!  ")).toBe("hello-world");
  expect(headingSlug("Größe & Maße")).toBe("größe--maße");
  expect(headingSlug("snake_case und kebab-case")).toBe("snake_case-und-kebab-case");
  expect(headingSlug("Kapitel 2: Die Reise")).toBe("kapitel-2-die-reise");
  expect(headingSlug("日本語 テキスト")).toBe("日本語-テキスト");
  // Nichts übrig: keine Kennung.
  expect(headingSlug("???")).toBeUndefined();
  expect(headingSlug("   ")).toBeUndefined();
});

/** Ein Dokument als DOM: `<h2>`, Fußnote und ein zweites Dokument mit denselben Kennungen. */
function documents() {
  const host = document.createElement("div");
  host.innerHTML = `
    <div class="markdown" id="a">
      <h2 id="${ANCHOR_PREFIX}setup">Setup</h2>
      <ol><li id="${ANCHOR_PREFIX}fn-1">Fußnote</li></ol>
    </div>
    <div class="markdown" id="b">
      <h2 id="${ANCHOR_PREFIX}setup">Setup (anderes Dokument)</h2>
    </div>
    <h2 id="setup">Außerhalb</h2>`;
  const [a, b] = [host.querySelector("#a"), host.querySelector("#b")] as [Element, Element];
  return { host, a, b };
}

test("das Ziel eines In-Page-Links: erst die Kennung selbst, dann mit Präfix, nur im eigenen Dokument", () => {
  const { a, b } = documents();
  // Überschriften mit Präfix gefunden, auch wenn der Link `#setup` heißt.
  expect(findAnchor(a, "setup")?.textContent).toBe("Setup");
  // Fußnoten tragen das Präfix schon in der Adresse.
  expect(findAnchor(a, `${ANCHOR_PREFIX}fn-1`)?.textContent).toBe("Fußnote");
  // Dieselbe Kennung in einem anderen Dokument der Seite führt nicht dorthin, und `#setup` außerhalb zählt nicht.
  expect(findAnchor(b, "setup")?.textContent).toBe("Setup (anderes Dokument)");
  expect(findAnchor(b, `${ANCHOR_PREFIX}fn-1`)).toBeUndefined();
  expect(findAnchor(a, "gibtsnicht")).toBeUndefined();
});
