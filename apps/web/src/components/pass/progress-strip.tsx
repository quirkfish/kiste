import { useTranslation } from "react-i18next";
import { markLabel } from "@/components/pass/pass-asset";
import type { CastEntry } from "@/lib/cast";
import { useWide } from "@/lib/hooks";
import { type PassMarks, type ProgressTone, progressTally, progressTone } from "@/lib/pass";
import { cn } from "@/lib/utils";

/**
 * Die Farben der Urteile (ADR 0029, Abschnitt 5): bestätigt grün, umgewählt Signalblau, keiner passt rot, kommentiert
 * gelb, offen neutral. `colors.test.ts` prüft, dass sie sich von Arbeitsfläche und Karte abheben (3:1).
 */
const TONES: Record<ProgressTone, string> = {
  confirmed: "bg-state-game-fg",
  repicked: "bg-signal",
  none: "bg-destructive",
  commented: "bg-state-attn-fg",
  open: "bg-border",
};

/**
 * Bis zu so vielen Assets hat jedes einen eigenen Strich mit Sprung; darüber würden die Striche schmaler als etwa 6 px, und
 * hunderte Tabstopps lägen vor dem Inhalt (der erste Durchgang durch kritzel hat gut 250 Assets).
 */
export const PROGRESS_BUTTONS = 40;

/** Ab so vielen Stücken stehen sie ohne Lücke: Eine Lücke von 1 px wäre breiter als das Stück. */
const GAPLESS = 120;

/**
 * Der Fortschritt des Durchgangs (ADR 0029, Abschnitt 5): bis `PROGRESS_BUTTONS` Assets und in breiter Ansicht ein Strich
 * je Asset in der Farbe seines Urteils, der aktuelle umrandet, ein Klick springt hin (`onJump`); darüber und am Handy (unter
 * `lg`, ein Strich von 8 px wäre kein Ziel für einen Finger) ein Streifen aus gleich breiten Stücken ohne Sprung, das
 * aktuelle in Projektfarbe (`bg-crate`, `data-crate` der Seite) und höher. Der Streifen ist für Screenreader ausgeblendet;
 * der Zähler darunter nennt die Zahlen („27 bestätigt · 1 umgewählt · 4 verworfen · 8 kommentiert · 240 offen“), Urteile
 * nur mit Zahl über 0. `index` -1: kein aktuelles (am Ende).
 */
export function ProgressStrip({
  entries,
  marks,
  index,
  onJump,
}: {
  entries: readonly CastEntry[];
  marks: PassMarks;
  index: number;
  onJump: (index: number) => void;
}) {
  const { t } = useTranslation();
  const wide = useWide();
  const jump = wide && entries.length <= PROGRESS_BUTTONS;
  const tally = progressTally(entries, marks);
  return (
    <div data-slot="pass-progress" className="grid min-w-0 gap-1.5">
      {jump ? (
        <nav aria-label={t("pass.progressLabel")} className="flex h-6 gap-0.5">
          {entries.map((entry, i) => {
            const mark = marks.get(entry.assetId);
            const tone = progressTone(mark);
            return (
              <button
                key={entry.assetId}
                type="button"
                data-mark={tone}
                aria-current={i === index ? "step" : undefined}
                aria-label={t("pass.jump", {
                  name: entry.name,
                  state: mark && tone !== "open" ? markLabel(t, mark) : t("pass.open"),
                })}
                onClick={() => onJump(i)}
                className={cn(
                  "min-w-0 max-w-10 flex-1 rounded-[3px] outline-none focus-visible:ring-3 focus-visible:ring-ring",
                  TONES[tone],
                  i === index && "ring-2 ring-foreground ring-offset-2 ring-offset-muted",
                )}
              />
            );
          })}
        </nav>
      ) : (
        <div
          aria-hidden
          data-slot="pass-progress-bar"
          className={cn("flex h-3 min-w-0 lg:h-4", entries.length < GAPLESS && "gap-px")}
        >
          {entries.map((entry, i) => {
            const tone = progressTone(marks.get(entry.assetId));
            return (
              <span
                key={entry.assetId}
                data-mark={tone}
                data-current={i === index ? "" : undefined}
                className={cn(
                  "min-w-0 flex-1 rounded-[1px]",
                  i === index ? "scale-y-150 bg-crate" : TONES[tone],
                )}
              />
            );
          })}
        </div>
      )}
      <p
        data-slot="pass-tally"
        className="relative flex flex-wrap gap-x-4 gap-y-0.5 text-muted-foreground text-xs"
      >
        {tally.map(({ tone, count }, i) => (
          <span key={tone} className="inline-flex items-center gap-1.5">
            <span aria-hidden className={cn("size-2 rounded-[2px]", TONES[tone])} />
            {i > 0 && <span className="sr-only"> · </span>}
            {t(`pass.tally.${tone}`, { count })}
          </span>
        ))}
      </p>
    </div>
  );
}
