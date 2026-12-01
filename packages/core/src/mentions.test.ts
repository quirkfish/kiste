import { describe, expect, test } from "vitest";
import { MENTION_CASES } from "../test/mention-cases.ts";
import { mentionedHandles, mentionsInText, mentionTrigger } from "./mentions.ts";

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
