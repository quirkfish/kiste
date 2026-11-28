import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { cn } from "cn";
import type { TFunction } from "i18next";
import { CheckIcon, MessageSquareIcon, StarIcon, XIcon } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { candidateSetQuery } from "@/api";
import { CastNote } from "@/components/cast/cast-details";
import { VerdictDialogs } from "@/components/cast/verdict-actions";
import type { Verdicts } from "@/components/cast/verdicts";
import { AudioStage, type PassVariant, PreviewStage } from "@/components/pass/pass-stage";
import { useShortcuts } from "@/components/shortcuts";
import { Button } from "@/components/ui/button";
import { candidateState, canTake } from "@/lib/candidates";
import type { CastEntry } from "@/lib/cast";
import type { HeldAction } from "@/lib/held-actions";
import { enterChoice, markOf, type PassMark } from "@/lib/pass";
import type { Shortcut } from "@/lib/shortcuts";

/**
 * Eine Taste als Hinweis an Knopf und Zeile; am Handy ohne (ADR 0015: Tastenhinweise ab `lg`). An einem Knopf (`quiet`)
 * gehört sie nicht zu seinem Namen.
 */
function Kbd({ children, quiet = false }: { children: ReactNode; quiet?: boolean }) {
  return (
    <kbd
      aria-hidden={quiet || undefined}
      className="rounded border bg-muted px-1 font-mono text-[11px] text-muted-foreground leading-4 max-lg:hidden"
    >
      {children}
    </kbd>
  );
}

/** Der Satz zu einem Urteil des Durchgangs („Gewählt: #2“). */
export const markLabel = (t: TFunction, mark: PassMark) =>
  t(`pass.verdict.${mark.verdict}`, { number: mark.number });

/**
 * Ein Asset im Durchgang (ADR 0025, Abschnitt 4): Name, Pfad im Spiel, Notiz (zwei Zeilen, aufklappbar), die große Ansicht
 * (Ton mit Wellenform, bis #353 bei den übrigen Typen Vorschau und Dateiinfo), die Varianten („Bisher“, die Kandidaten des
 * Laufs der aktuellen Version mit dem Favoriten, ohne Lauf „Aktuell“ und die Zahl der Läufe), die Urteile und ihre Tasten.
 * Hängt je Asset neu ein (`key`): Auswahl und Wiedergabe beginnen frisch, mit `autoplay` spielt der Ton sofort.
 *
 * Tasten: Leertaste abspielen, `B` bisher, `1`–`9` Kandidat (ohne Lauf `1` die aktuelle Version), Enter Passt bzw. „#n
 * nehmen“, `X` Keiner passt, `C` kommentieren, Pfeile blättern (`onStep`). Ein Urteil meldet `onJudged`.
 */
export function PassAsset({
  project,
  entry,
  heading,
  focus,
  autoplay,
  mark,
  verdicts,
  mayWrite,
  mayComment,
  onJudged,
  onStep,
}: {
  project: string;
  entry: CastEntry;
  /** Was über dem Namen steht (Fortschritt). */
  heading: ReactNode;
  /** Beim Einhängen geht der Fokus auf den Namen (nach einem Wechsel; Tasten gehören danach der Seite). */
  focus: boolean;
  autoplay: boolean;
  /** Das Urteil, das das Asset in diesem Durchgang schon hat. */
  mark: PassMark | undefined;
  verdicts: Verdicts;
  mayWrite: boolean;
  mayComment: boolean;
  onJudged: (mark: PassMark) => void;
  onStep: (direction: 1 | -1) => void;
}) {
  const { t } = useTranslation();
  const [variant, setVariant] = useState<PassVariant>("current");
  const [playToken, setPlayToken] = useState(autoplay ? 1 : 0);
  const [dialog, setDialog] = useState<"none" | "comment">();
  const audio = useRef<HTMLAudioElement | null>(null);
  const name = useRef<HTMLHeadingElement>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: nur beim Einhängen (je Asset neu, `key`)
  useEffect(() => {
    if (focus) name.current?.focus({ preventScroll: true });
  }, []);
  const isAudio = entry.type === "audio";
  const run = entry.currentRun;
  const set = useQuery({ ...candidateSetQuery(run?.id ?? ""), enabled: run !== null });
  const candidates = run ? (set.data?.candidates ?? []) : [];

  const play = () => setPlayToken((token) => token + 1);
  const choose = (next: PassVariant) => {
    setVariant(next);
    if (isAudio) play();
  };
  const toggle = () => {
    const element = audio.current;
    if (element && !element.paused) element.pause();
    else play();
  };
  const selected = typeof variant === "number" ? variant : undefined;
  const takeable = (number: number) => {
    const candidate = candidates.find((c) => c.number === number);
    return candidate !== undefined && set.data !== undefined
      ? canTake(candidateState(set.data, candidate))
      : false;
  };
  const choice = enterChoice(entry, selected, takeable);
  const judged = (action: HeldAction | "comment" | undefined) => {
    if (action === "comment") onJudged({ verdict: "commented", state: "done" });
    else if (action) onJudged(markOf(action));
  };
  const enter = () =>
    judged(choice.kind === "take" ? verdicts.take(entry, choice.number) : verdicts.pass(entry));

  const variantLabel = (v: PassVariant) =>
    v === "old"
      ? t("pass.compare", { version: entry.compareVersion })
      : v === "current"
        ? t("pass.current", { version: entry.currentVersion })
        : t("pass.candidate", { number: v });
  const agent = entry.creator?.name ?? t("sets.agent");
  // Die Kandidaten mit eigener Taste; ohne Lauf ist `1` die aktuelle Version.
  const keyed = candidates.filter((c) => c.number >= 1 && c.number <= 9);
  const shortcuts: Shortcut[] = [
    { key: " ", description: "pass.keys.play", handler: toggle },
    ...(entry.compareVersion !== null
      ? [{ key: "b", description: "pass.keys.compare", handler: () => choose("old") }]
      : []),
    ...(run
      ? keyed.map((c) => ({
          key: String(c.number),
          description: "pass.keys.candidate",
          handler: () => choose(c.number),
        }))
      : [{ key: "1", description: "pass.keys.current", handler: () => choose("current") }]),
    ...(mayWrite
      ? [
          { key: "Enter", description: "pass.keys.enter", handler: enter },
          { key: "x", description: "pass.keys.none", handler: () => setDialog("none") },
        ]
      : []),
    ...(mayComment
      ? [{ key: "c", description: "pass.keys.comment", handler: () => setDialog("comment") }]
      : []),
    { key: "ArrowLeft", description: "pass.keys.previous", handler: () => onStep(-1) },
    { key: "ArrowRight", description: "pass.keys.next", handler: () => onStep(1) },
  ];
  useShortcuts(shortcuts);

  /** Ein Schalter der Varianten: gewählt (`aria-pressed`), mit Taste. */
  const variantButton = (
    v: PassVariant,
    key: string | undefined,
    label: ReactNode,
    ariaLabel?: string,
  ) => (
    <Button
      key={String(v)}
      type="button"
      variant="outline"
      size="sm"
      aria-label={ariaLabel}
      aria-pressed={variant === v}
      data-variant={String(v)}
      className={cn(variant === v && "ring-1 ring-foreground")}
      onClick={() => choose(v)}
    >
      {key && <Kbd quiet>{key}</Kbd>}
      {label}
    </Button>
  );

  const { usage } = entry;
  return (
    <article aria-labelledby="pass-asset-name" className="grid min-w-0 gap-4">
      <div className="grid min-w-0 gap-1">
        {heading}
        <h1
          ref={name}
          id="pass-asset-name"
          tabIndex={-1}
          className="break-words font-semibold text-2xl outline-none"
        >
          {entry.name}
        </h1>
        {usage.path ? (
          <code className="break-all font-mono text-muted-foreground text-xs">{usage.path}</code>
        ) : (
          <span className="text-muted-foreground text-xs">{t("cast.notInGame")}</span>
        )}
        <CastNote note={entry.note} />
      </div>

      {isAudio ? (
        <AudioStage
          entry={entry}
          variant={variant}
          variantLabel={variantLabel(variant)}
          playToken={playToken}
          audio={audio}
          onToggle={toggle}
        />
      ) : (
        <PreviewStage entry={entry} />
      )}

      <fieldset className="relative flex min-w-0 flex-wrap items-center gap-1.5">
        <legend className="sr-only">{t("pass.variants")}</legend>
        {entry.compareVersion === null ? (
          <Button type="button" variant="outline" size="sm" disabled data-variant="old">
            <Kbd quiet>B</Kbd>
            {t("pass.noCompare")}
          </Button>
        ) : (
          variantButton("old", "B", variantLabel("old"))
        )}
        {run
          ? candidates.map((c) =>
              variantButton(
                c.number,
                c.number <= 9 ? String(c.number) : undefined,
                <>
                  #{c.number}
                  {c.number === run.favorite && (
                    <span className="inline-flex items-center gap-0.5 text-amber-700 dark:text-amber-300">
                      <StarIcon className="size-3 fill-current" aria-hidden />
                      {t("cast.details.favorite")}
                    </span>
                  )}
                </>,
                c.number === run.favorite
                  ? t("pass.candidateFavorite", { number: c.number, agent })
                  : t("pass.candidate", { number: c.number }),
              ),
            )
          : variantButton("current", "1", variantLabel("current"))}
        {!run && entry.runs > 0 && (
          <Link
            to="/p/$project/a/$asset"
            params={{ project, asset: entry.slug }}
            className="inline-flex items-center px-1 text-sm underline-offset-3 hover:underline max-lg:min-h-11"
          >
            {t("cast.runs", { count: entry.runs })}
          </Link>
        )}
      </fieldset>

      {(mayWrite || mayComment) && (
        <fieldset className="relative flex min-w-0 flex-wrap items-center gap-2">
          <legend className="sr-only">{t("cast.verdict.label", { name: entry.name })}</legend>
          {mayWrite && (
            <Button type="button" onClick={enter}>
              <Kbd quiet>↵</Kbd>
              <CheckIcon />
              {choice.kind === "take"
                ? t("pass.take", { number: choice.number })
                : t("cast.verdict.pass")}
            </Button>
          )}
          {mayWrite && (
            <Button type="button" variant="outline" onClick={() => setDialog("none")}>
              <Kbd quiet>X</Kbd>
              <XIcon />
              {t("pass.none")}
            </Button>
          )}
          {mayComment && (
            <Button type="button" variant="outline" onClick={() => setDialog("comment")}>
              <Kbd quiet>C</Kbd>
              <MessageSquareIcon />
              {t("cast.verdict.comment")}
            </Button>
          )}
          {mark && (
            <span data-slot="pass-mark" className="text-muted-foreground text-sm">
              {t("pass.yourVerdict", { verdict: markLabel(t, mark) })}
            </span>
          )}
        </fieldset>
      )}

      {/* Für das Auge; zugänglich sind die Tasten über „?“ (die Übersicht der Seite). */}
      <p
        aria-hidden
        className="flex flex-wrap gap-x-4 gap-y-1.5 border-t pt-3 text-muted-foreground text-xs max-lg:hidden"
      >
        {isAudio && (
          <span>
            <Kbd>{t("shortcuts.keys.space")}</Kbd> {t("pass.hint.play")}
          </span>
        )}
        {entry.compareVersion !== null && (
          <span>
            <Kbd>B</Kbd> {t("pass.hint.compare")}
          </span>
        )}
        {run ? (
          keyed.length > 0 && (
            <span>
              <Kbd>1</Kbd>
              {keyed.length > 1 && (
                <>
                  –<Kbd>{String(keyed.at(-1)?.number)}</Kbd>
                </>
              )}{" "}
              {t("pass.hint.candidate")}
            </span>
          )
        ) : (
          <span>
            <Kbd>1</Kbd> {t("pass.hint.current")}
          </span>
        )}
        {mayWrite && (
          <>
            <span>
              <Kbd>↵</Kbd> {t("pass.hint.enter")}
            </span>
            <span>
              <Kbd>X</Kbd> {t("pass.hint.none")}
            </span>
          </>
        )}
        {mayComment && (
          <span>
            <Kbd>C</Kbd> {t("pass.hint.comment")}
          </span>
        )}
        <span>
          <Kbd>←</Kbd> <Kbd>→</Kbd> {t("pass.hint.step")}
        </span>
        <span>
          <Kbd>{t("shortcuts.keys.escape")}</Kbd> {t("pass.hint.back")}
        </span>
      </p>

      <VerdictDialogs
        entry={entry}
        project={project}
        dialog={dialog}
        onDialogChange={setDialog}
        verdicts={verdicts}
        mayComment={mayComment}
        onJudged={judged}
      />
    </article>
  );
}
