import { mentionedHandles } from "@kiste/core/mentions";
import { cleanup, render } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";
import MarkdownView from "@/components/asset-detail/markdown-view";
import { MENTION_CASES } from "../../../packages/core/test/mention-cases.ts";
import { insertMention, mentionTrigger } from "./lib/mentions";

afterEach(cleanup);

// Welche Stellen Erwähnungen sind, prüft `@kiste/core/mentions` (`mentions.test.ts`); hier, dass die Web-UI dieselben
// nimmt.
test.each(MENTION_CASES)("hebt dieselben Erwähnungen hervor wie der Server: %j", (body) => {
  const { container } = render(<MarkdownView compact text={body} />);
  const marked = [...container.querySelectorAll(".mention")].map((el) =>
    (el.textContent ?? "").slice(1).toLowerCase(),
  );
  expect([...new Set(marked)]).toEqual(mentionedHandles(body));
});

test("die Vervollständigung kommt aus demselben Parser: nicht in Code und Adressen", () => {
  expect(mentionTrigger("Hallo @ra", 9)).toEqual({ start: 6, prefix: "ra" });
  expect(mentionTrigger("`@ra`", 4)).toBeNull();
  expect(mentionTrigger("https://example.com/@ra", 23)).toBeNull();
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
