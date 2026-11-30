import { describe, expect, it } from "vitest";
import { markdownToPlainText } from "@/lib/markdown-text";

describe("markdownToPlainText", () => {
  it("drops emphasis, code and strikethrough but keeps the words", () => {
    expect(markdownToPlainText("**Drohnenmine**: a *small* `idle` game, ~~not~~ __done__")).toBe(
      "Drohnenmine: a small idle game, not done",
    );
  });

  it("keeps the text of links and the alt text of images, not their addresses", () => {
    expect(
      markdownToPlainText("See [the wiki](https://example.com/wiki) and ![a crate](crate.png)."),
    ).toBe("See the wiki and a crate.");
    expect(markdownToPlainText("Mail <mailto:team@example.com>")).toBe(
      "Mail mailto:team@example.com",
    );
  });

  it("removes headings, quotes, list markers, tasks and rules, joining lines with spaces", () => {
    const text = [
      "# Space Boys",
      "",
      "> A game about",
      "> boys in space",
      "",
      "- [x] ships",
      "* aliens",
      "1. planets",
      "",
      "---",
      "Setext",
      "======",
    ].join("\n");
    expect(markdownToPlainText(text)).toBe(
      "Space Boys A game about boys in space ships aliens planets Setext",
    );
  });

  it("keeps the code of a fenced block and the cells of a table", () => {
    expect(markdownToPlainText("```ts\nconst a = 1;\n```")).toBe("const a = 1;");
    expect(markdownToPlainText("| Name | Size |\n| --- | :-: |\n| Hull | 3 |")).toBe(
      "Name Size Hull 3",
    );
  });

  it("leaves snake_case, lone asterisks and escaped characters alone", () => {
    expect(markdownToPlainText("set_hull_color uses 2 * 3 and \\*literal\\*")).toBe(
      "set_hull_color uses 2 * 3 and *literal*",
    );
  });

  it("keeps raw HTML as text (React escapes it when rendering)", () => {
    expect(markdownToPlainText("<b>bold</b>")).toBe("<b>bold</b>");
  });

  it("shortens to at most maxLength characters at a word boundary with an ellipsis", () => {
    const text = "A small idle game about dwarves digging for gold in a deep mine";
    expect(markdownToPlainText(text, 200)).toBe(text);
    const short = markdownToPlainText(text, 30);
    expect(short).toBe("A small idle game about…");
    expect(short.length).toBeLessThanOrEqual(30);
    // Ohne Wortgrenze in der zweiten Hälfte wird mitten im Wort gekürzt.
    expect(markdownToPlainText("Supercalifragilistic", 8)).toBe("Superca…");
    expect(markdownToPlainText("abc", 1)).toBe("…");
    expect(markdownToPlainText("abc", 0)).toBe("");
  });

  it("removes nested emphasis completely", () => {
    expect(markdownToPlainText("**Fett mit *kursiv* darin** und mehr")).toBe(
      "Fett mit kursiv darin und mehr",
    );
    expect(markdownToPlainText("*a **b** c*")).toBe("a b c");
    expect(markdownToPlainText("__unter _strich_ drin__")).toBe("unter strich drin");
  });

  it("never cuts an emoji or a composed character apart", () => {
    const rockets = markdownToPlainText("ab🚀🚀🚀🚀", 4);
    expect(rockets).toBe("ab🚀…");
    expect(rockets.isWellFormed()).toBe(true);
    // Ein zerlegtes „ü“ (u + Trema) zählt als ein Zeichen und bleibt „ü“.
    expect(markdownToPlainText("Müller und Söhne", 3)).toBe("Mü…");
    expect(markdownToPlainText("Müller")).toBe("Müller");
    // Ein Emoji aus mehreren Code Points (Familie mit Verbindern) ist ein Zeichen.
    expect(markdownToPlainText("x👨‍👩‍👧y👨‍👩‍👧z", 3)).toBe("x👨‍👩‍👧…");
  });

  it("keeps a number at the start of a paragraph line, unless the list starts with 1 or follows a blank line", () => {
    expect(markdownToPlainText("Das Spiel erschien\n2019. Seitdem wächst es.")).toBe(
      "Das Spiel erschien 2019. Seitdem wächst es.",
    );
    expect(markdownToPlainText("Schritte:\n1. graben\n2. bauen")).toBe("Schritte: graben bauen");
    expect(markdownToPlainText("Schritte:\n\n3. graben\n4. bauen")).toBe("Schritte: graben bauen");
  });

  it("keeps the text of a footnote without its marker and drops link definitions", () => {
    expect(
      markdownToPlainText(
        "Footnote[^1] and a [link][wiki].\n\n[^1]: note text\n[wiki]: https://example.com",
      ),
    ).toBe("Footnote and a link. note text");
  });

  it("handles parentheses in link addresses", () => {
    expect(markdownToPlainText("Siehe [Wiki](https://de.wikipedia.org/wiki/Foo_(bar)) hier")).toBe(
      "Siehe Wiki hier",
    );
  });

  it("leaves the content of code alone and pipes outside tables as they are", () => {
    expect(markdownToPlainText("```sh\n# comment\nrm *.tmp *\n```")).toBe("# comment rm *.tmp *");
    expect(markdownToPlainText("Use `a|b` or `**x**`")).toBe("Use a|b or **x**");
    expect(markdownToPlainText("a|b")).toBe("a|b");
  });

  it("decodes entities and drops HTML comments", () => {
    expect(markdownToPlainText("Tom &amp; Jerry &#8211; &lt;3 <!-- intern -->")).toBe(
      "Tom & Jerry – <3",
    );
  });

  it("returns an empty string for empty or markup-only input", () => {
    expect(markdownToPlainText("")).toBe("");
    expect(markdownToPlainText("---\n\n> ")).toBe("");
  });
});
