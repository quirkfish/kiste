import { describe, expect, test } from "vitest";
import { MENTION_CASES } from "../test/mention-cases.ts";
import { mentionedHandles, mentionsInText, mentionTrigger } from "./mentions.ts";

describe("@Erwähnungen", () => {
  test.each(MENTION_CASES)("%j → %j", (body, handles) => {
    expect(mentionedHandles(body)).toEqual(handles);
  });

  test("im Text: Stelle und Schreibweise, ohne Bindestrich am Ende", () => {
    expect(mentionsInText("Hi @Rainer- und @x")).toEqual([
      { handle: "rainer", start: 3, end: 10 },
      { handle: "x", start: 16, end: 18 },
    ]);
  });
});

describe("Vervollständigung", () => {
  test("@ am Wortanfang, das Getippte danach ist das Präfix", () => {
    expect(mentionTrigger("@", 1)).toEqual({ start: 0, prefix: "" });
    expect(mentionTrigger("Hallo @ra", 9)).toEqual({ start: 6, prefix: "ra" });
    expect(mentionTrigger("Hallo @Comfy-b", 14)).toEqual({ start: 6, prefix: "Comfy-b" });
    expect(mentionTrigger("zeile\n@an", 9)).toEqual({ start: 6, prefix: "an" });
    expect(mentionTrigger("(@an", 4)).toEqual({ start: 1, prefix: "an" });
    expect(mentionTrigger("**@an", 5)).toEqual({ start: 2, prefix: "an" });
  });

  test("nur bis zum Cursor: Text dahinter zählt nicht, ein Leerzeichen beendet die Erwähnung", () => {
    expect(mentionTrigger("Hallo @ra und mehr", 9)).toEqual({ start: 6, prefix: "ra" });
    expect(mentionTrigger("Hallo @ra und", 13)).toBeNull();
    expect(mentionTrigger("Hallo @ra ", 10)).toBeNull();
    expect(mentionTrigger("Hallo @ra", 5)).toBeNull();
  });

  test("keine Erwähnung in Adressen, Wörtern und doppelten @", () => {
    expect(mentionTrigger("mail an a@b", 11)).toBeNull();
    expect(mentionTrigger("mail@", 5)).toBeNull();
    expect(mentionTrigger("@@an", 4)).toBeNull();
    expect(mentionTrigger("a.@an", 5)).toBeNull();
    // Länger als ein Handle sein darf: Dann gibt es nichts mehr zu vervollständigen.
    expect(mentionTrigger(`@${"a".repeat(33)}`, 34)).toBeNull();
    expect(mentionTrigger(`@${"a".repeat(32)}`, 33)).toEqual({ start: 0, prefix: "a".repeat(32) });
  });

  test("nicht in Code und Links, wie bei fertigen Erwähnungen", () => {
    expect(mentionTrigger("`@ra`", 4)).toBeNull();
    expect(mentionTrigger("```\n@ra", 7)).toBeNull();
    expect(mentionTrigger("siehe https://example.com/@ra", 29)).toBeNull();
    expect(mentionTrigger("[@ra](https://example.com)", 4)).toBeNull();
    // Ein Backtick ohne Gegenstück ist kein Code.
    expect(mentionTrigger("`@ra", 4)).toEqual({ start: 1, prefix: "ra" });
  });
});
