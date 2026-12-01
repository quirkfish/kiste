import { expect, test } from "vitest";
import { ANCHOR_PREFIX, findAnchor, headingSlug } from "@/lib/markdown-anchors";

test("heading id like GitHub: lower case, punctuation removed, spaces become hyphens", () => {
  expect(headingSlug("Setup")).toBe("setup");
  expect(headingSlug("  Hello, World!  ")).toBe("hello-world");
  // Non-ASCII letters stay.
  expect(headingSlug("Größe & Maße")).toBe("größe--maße");
  expect(headingSlug("snake_case and kebab-case")).toBe("snake_case-and-kebab-case");
  expect(headingSlug("Chapter 2: The Journey")).toBe("chapter-2-the-journey");
  expect(headingSlug("日本語 テキスト")).toBe("日本語-テキスト");
  // Nothing left: no id.
  expect(headingSlug("???")).toBeUndefined();
  expect(headingSlug("   ")).toBeUndefined();
});

/** A document as DOM: `<h2>`, footnote and a second document with the same ids. */
function documents() {
  const host = document.createElement("div");
  host.innerHTML = `
    <div class="markdown" id="a">
      <h2 id="${ANCHOR_PREFIX}setup">Setup</h2>
      <ol><li id="${ANCHOR_PREFIX}fn-1">Footnote</li></ol>
    </div>
    <div class="markdown" id="b">
      <h2 id="${ANCHOR_PREFIX}setup">Setup (other document)</h2>
    </div>
    <h2 id="setup">Outside</h2>`;
  const [a, b] = [host.querySelector("#a"), host.querySelector("#b")] as [Element, Element];
  return { host, a, b };
}

test("the target of an in-page link: first the id itself, then with prefix, only in its own document", () => {
  const { a, b } = documents();
  // Headings with prefix are found even if the link is `#setup`.
  expect(findAnchor(a, "setup")?.textContent).toBe("Setup");
  // Footnotes already carry the prefix in the address.
  expect(findAnchor(a, `${ANCHOR_PREFIX}fn-1`)?.textContent).toBe("Footnote");
  // The same id in another document on the page does not lead there, and `#setup` outside does not count.
  expect(findAnchor(b, "setup")?.textContent).toBe("Setup (other document)");
  expect(findAnchor(b, `${ANCHOR_PREFIX}fn-1`)).toBeUndefined();
  expect(findAnchor(a, "missing")).toBeUndefined();
});
