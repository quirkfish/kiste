import { useTranslation } from "react-i18next";
import type { MarkFailure } from "@/components/sets/use-candidates";
import { Button } from "@/components/ui/button";
import { errorText } from "@/lib/errors";

/**
 * Die Markierungen, die der Server abgelehnt hat, jede mit den Nummern der Kandidaten und dem Grund (übersetzt); die Kachel
 * zeigt wieder den bestätigten Stand. Die Meldung bleibt stehen, bis jemand sie ausblendet: Sie steht nicht im Weg und geht
 * nicht verloren, wenn die nächste Markierung gelingt. `numberOf` gibt die Nummer zur ID eines Kandidaten.
 */
export function MarkFailures({
  failures,
  numberOf,
  onDismiss,
}: {
  failures: readonly MarkFailure[];
  numberOf: (id: string) => number | undefined;
  onDismiss: () => void;
}) {
  const { t } = useTranslation();
  if (failures.length === 0) return null;
  return (
    <div
      role="alert"
      className="flex items-start gap-3 rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-sm"
    >
      <ul className="grid min-w-0 flex-1 gap-1">
        {failures.map((failure) => {
          const numbers = failure.ids.map((id) => numberOf(id) ?? "?");
          return (
            <li key={failure.id}>
              {t("sets.markFailed", { count: numbers.length, numbers: numbers.join(", ") })}{" "}
              <span className="text-destructive">{errorText(t, failure.error, "sets")}</span>
            </li>
          );
        })}
      </ul>
      <Button type="button" variant="outline" size="sm" onClick={onDismiss}>
        {t("sets.dismiss")}
      </Button>
    </div>
  );
}
