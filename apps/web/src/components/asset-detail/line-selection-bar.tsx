import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Field } from "@/components/form";
import { Button } from "@/components/ui/button";
import { pinPlace } from "@/lib/pins";
import type { LineSelection } from "@/lib/text-lines";

/** A number from a number input; `undefined` while it is not an integer (empty field while typing). */
const wholeNumber = (value: string) => {
  const number = Number.parseInt(value, 10);
  return Number.isFinite(number) ? number : undefined;
};

/**
 * The selected lines of a text as a form (F-53): from and to for typing (the way without a mouse, also for touch) and
 * "Comment on lines 12–14". A click on a line number fills it in. The numbers stay within the text (1 to `lineCount`);
 * an end before the start moves the start along.
 */
export function LineSelectionBar({
  selection,
  lineCount,
  onChange,
  onComment,
}: {
  selection: LineSelection;
  lineCount: number;
  /** New selection; `undefined` clears it. */
  onChange: (selection: LineSelection | undefined) => void;
  onComment: () => void;
}) {
  const { t } = useTranslation();
  // An empty field (while typing a new number) is not a number and does not change the selection: it shows its text
  // until a number is there or the field is left.
  const [typed, setTyped] = useState<{ from?: string; to?: string }>({});
  const place = pinPlace(t, {
    anchor: { kind: "lines", from: selection.from, to: selection.to },
    number: 0,
  });
  const clamp = (value: number) => Math.min(lineCount, Math.max(1, value));

  /** Input in `field`: a number changes the selection, anything else stays as text in the field. */
  const edit = (field: "from" | "to", text: string) => {
    const number = wholeNumber(text);
    if (number === undefined) return setTyped({ ...typed, [field]: text });
    setTyped({ ...typed, [field]: undefined });
    const value = clamp(number);
    if (field === "from") {
      onChange({ anchor: value, from: value, to: Math.max(selection.to, value) });
    } else {
      const from = Math.min(selection.from, value);
      onChange({ anchor: from, from, to: value });
    }
  };

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        onComment();
      }}
    >
      <fieldset className="flex min-w-0 flex-wrap items-end gap-x-3 gap-y-2 rounded-xl border bg-secondary/40 p-2.5">
        <legend className="sr-only">{t("viewer.text.pins.selection")}</legend>
        {(["from", "to"] as const).map((field) => (
          <div key={field} className="w-28">
            <Field
              label={t(`viewer.text.pins.${field}`)}
              type="number"
              inputMode="numeric"
              min={1}
              max={lineCount}
              value={typed[field] ?? selection[field]}
              onBlur={() => setTyped({})}
              onChange={(event) => edit(field, event.target.value)}
            />
          </div>
        ))}
        <Button type="submit">{t("viewer.text.pins.write", { place })}</Button>
        <Button type="button" variant="ghost" onClick={() => onChange(undefined)}>
          {t("viewer.text.pins.clear")}
        </Button>
      </fieldset>
    </form>
  );
}
