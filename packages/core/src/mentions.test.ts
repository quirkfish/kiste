import { describe, expect, test } from "vitest";
import { MENTION_CASES } from "../test/mention-cases.ts";
import { COMMENT_MAX_LENGTH } from "./index.ts";
import {
  blankMentionFree,
  MENTION_MARKDOWN_MAX_LENGTH,
  mentionedHandles,
  mentionsInText,
  mentionTrigger,
} from "./mentions.ts";

describe("@mentions", () => {
  test.each(MENTION_CASES)("%j → %j", (body, handles) => {
    expect(mentionedHandles(body)).toEqual(handles);
  });

  test("in text: position and case, without a trailing hyphen", () => {
    expect(mentionsInText("Hi @Alexis- and @x")).toEqual([
      { handle: "alexis", start: 3, end: 10 },
      { handle: "x", start: 16, end: 18 },
    ]);
  });
});

describe("Completion", () => {
  test("@ at the start of a word, what is typed after it is the prefix", () => {
    expect(mentionTrigger("@", 1)).toEqual({ start: 0, prefix: "" });
    expect(mentionTrigger("Hello @al", 9)).toEqual({ start: 6, prefix: "al" });
    expect(mentionTrigger("Hello @Comfy-b", 14)).toEqual({ start: 6, prefix: "Comfy-b" });
    expect(mentionTrigger("lines\n@an", 9)).toEqual({ start: 6, prefix: "an" });
    expect(mentionTrigger("(@an", 4)).toEqual({ start: 1, prefix: "an" });
    expect(mentionTrigger("**@an", 5)).toEqual({ start: 2, prefix: "an" });
  });

  test("only up to the cursor: text after it does not count, a space ends the mention", () => {
    expect(mentionTrigger("Hello @al and more", 9)).toEqual({ start: 6, prefix: "al" });
    expect(mentionTrigger("Hello @al and", 13)).toBeNull();
    expect(mentionTrigger("Hello @al ", 10)).toBeNull();
    expect(mentionTrigger("Hello @al", 5)).toBeNull();
  });

  test("no mention in addresses, words and double @", () => {
    expect(mentionTrigger("mail to a@b", 11)).toBeNull();
    expect(mentionTrigger("mail@", 5)).toBeNull();
    expect(mentionTrigger("@@an", 4)).toBeNull();
    expect(mentionTrigger("a.@an", 5)).toBeNull();
    // Longer than a handle may be: then there is nothing left to complete.
    expect(mentionTrigger(`@${"a".repeat(33)}`, 34)).toBeNull();
    expect(mentionTrigger(`@${"a".repeat(32)}`, 33)).toEqual({ start: 0, prefix: "a".repeat(32) });
  });

  test("not in code and links, as with finished mentions", () => {
    expect(mentionTrigger("`@al`", 4)).toBeNull();
    expect(mentionTrigger("```\n@al", 7)).toBeNull();
    expect(mentionTrigger("check https://example.com/@al", 29)).toBeNull();
    expect(mentionTrigger("[@al](https://example.com)", 4)).toBeNull();
    // A backtick without a counterpart is not code.
    expect(mentionTrigger("`@al", 4)).toEqual({ start: 1, prefix: "al" });
  });
});

describe("bounded cost (S-19 of #8)", () => {
  const timedHandles = (body: string) => {
    const start = performance.now();
    const handles = mentionedHandles(body);
    return { handles, ms: performance.now() - start };
  };

  test("20,000 characters of nesting and emphasis: under 100 ms, no stack overflow, the mention counts", () => {
    for (const unit of ["a*_", "]", "1. ", "- ", "> ", "[", "<", "` "]) {
      const body = `${unit.repeat(Math.floor((COMMENT_MAX_LENGTH - 10) / unit.length))} @alex`;
      const { handles, ms } = timedHandles(body);
      expect(ms, unit).toBeLessThan(100);
      expect(handles, unit).toEqual(["alex"]);
    }
  });

  test("a long run of hyphens or many @ in plain text", () => {
    for (const body of [`@alex${"-".repeat(19_990)}`, "@alex ".repeat(3300), "@".repeat(20_000)]) {
      const start = performance.now();
      mentionsInText(body);
      expect(performance.now() - start).toBeLessThan(100);
    }
    expect(mentionsInText(`@alex${"-".repeat(500)}`).map((m) => m.handle)).toEqual(["alex"]);
  });

  test("without @ nothing is parsed", () => {
    expect(timedHandles("1. ".repeat(6666)).ms).toBeLessThan(100);
  });

  test("long comments: code, links and addresses still do not count", () => {
    const padding = `${"Lorem ipsum. ".repeat(100)}\n\n`;
    expect(padding.length).toBeGreaterThan(MENTION_MARKDOWN_MAX_LENGTH);
    for (const [body, handles] of MENTION_CASES) {
      expect(mentionedHandles(padding + body), body).toEqual(handles);
      const found = mentionsInText(blankMentionFree(body)).map((m) => m.handle);
      expect([...new Set(found)], body).toEqual(handles);
    }
  });
});
