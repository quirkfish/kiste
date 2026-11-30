import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Field } from "@/components/form";
import { Button } from "@/components/ui/button";
import { pinPlace } from "@/lib/pins";
import type { LineSelection } from "@/lib/text-lines";

/** Eine Zahl aus einem Zahlenfeld; `undefined`, solange sie keine ganze Zahl ist (leeres Feld beim Tippen). */
const wholeNumber = (value: string) => {
  const number = Number.parseInt(value, 10);
  return Number.isFinite(number) ? number : undefined;
};

/**
 * Die gewählten Zeilen eines Textes als Formular (F-53): von und bis zum Eintippen (der Weg ohne Maus, auch für
 * Berührung) und „Kommentar zu Zeilen 12–14“. Ein Klick auf eine Zeilennummer füllt es aus. Die Zahlen bleiben
 * im Text (1 bis `lineCount`); ein Ende vor dem Anfang rückt den Anfang nach.
 */
export function LineSelectionBar({
  selection,
  lineCount,
  onChange,
  onComment,
}: {
  selection: LineSelection;
  lineCount: number;
  /** Neue Auswahl; `undefined` hebt sie auf. */
  onChange: (selection: LineSelection | undefined) => void;
  onComment: () => void;
}) {
  const { t } = useTranslation();
  // Ein leeres Feld (beim Tippen einer neuen Zahl) ist keine Zahl und ändert die Auswahl nicht: Es zeigt seinen Text, bis
  // eine Zahl dasteht oder das Feld verlassen wird.
  const [typed, setTyped] = useState<{ from?: string; to?: string }>({});
  const place = pinPlace(t, {
    anchor: { kind: "lines", from: selection.from, to: selection.to },
    number: 0,
  });
  const clamp = (value: number) => Math.min(lineCount, Math.max(1, value));

  /** Eine Eingabe in `field`: eine Zahl ändert die Auswahl, alles andere bleibt als Text im Feld. */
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
