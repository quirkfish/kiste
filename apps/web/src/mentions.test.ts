import { expect, test } from "vitest";
import { insertMention, MENTION, mentionTrigger } from "./lib/mentions";

test("Erwähnung beginnt mit @ am Wortanfang; das Getippte danach ist das Präfix", () => {
  expect(mentionTrigger("@", 1)).toEqual({ start: 0, prefix: "" });
  expect(mentionTrigger("Hallo @ra", 9)).toEqual({ start: 6, prefix: "ra" });
  expect(mentionTrigger("Hallo @Comfy-b", 14)).toEqual({ start: 6, prefix: "Comfy-b" });
  expect(mentionTrigger("zeile\n@an", 9)).toEqual({ start: 6, prefix: "an" });
  expect(mentionTrigger("(@an", 4)).toEqual({ start: 1, prefix: "an" });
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

test("Einfügen ersetzt @präfix durch @handle und ein Leerzeichen; der Cursor steht dahinter", () => {
  const text = "Hallo @ra";
  const trigger = mentionTrigger(text, 9);
  if (!trigger) throw new Error("keine Erwähnung");
  expect(insertMention(text, trigger, 9, "rainer")).toEqual({
    text: "Hallo @rainer ",
    caret: 14,
  });
  // Mitten im Text: Was dahinter steht, bleibt; steht schon ein Leerzeichen da, kommt kein zweites.
  const middle = "Hallo @ra und mehr";
  const inMiddle = mentionTrigger(middle, 9);
  if (!inMiddle) throw new Error("keine Erwähnung");
  expect(insertMention(middle, inMiddle, 9, "rainer")).toEqual({
    text: "Hallo @rainer und mehr",
    caret: 14,
  });
  // Ohne Leerzeichen dahinter bekommt es eins.
  const glued = "Hallo @ra!";
  const gluedTrigger = mentionTrigger(glued, 9);
  if (!gluedTrigger) throw new Error("keine Erwähnung");
  expect(insertMention(glued, gluedTrigger, 9, "rainer").text).toBe("Hallo @rainer !");
});

test("fertige Erwähnungen im Text wie auf dem Server", () => {
  const handles = (text: string) => [...text.matchAll(MENTION)].map((match) => match[1]);
  expect(handles("@rainer und @Comfy-Bot, @a1.")).toEqual(["rainer", "Comfy-Bot", "a1"]);
  expect(handles("mail@host.de a@b @-x @@y")).toEqual([]);
  // Ein Bindestrich am Ende gehört nicht mehr zum Handle.
  expect(handles("@x- und @y--z")).toEqual(["x", "y"]);
});
