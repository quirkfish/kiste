import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { cn } from "cn";
import type { TFunction } from "i18next";
import { CheckIcon, LayersIcon, MessageSquareIcon, StarIcon, XIcon } from "lucide-react";
import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { candidateSetQuery } from "@/api";
import { CastNote } from "@/components/cast/cast-details";
import { VerdictDialogs } from "@/components/cast/verdict-actions";
import type { Verdicts } from "@/components/cast/verdicts";
import { AudioStage, type PassVariant, ViewStage } from "@/components/pass/pass-stage";
import { PhoneSheet } from "@/components/phone-sheet";
import { useShortcuts } from "@/components/shortcuts";
import { Button } from "@/components/ui/button";
import { candidateState, canTake } from "@/lib/candidates";
import { type CastEntry, usageLabel } from "@/lib/cast";
import type { HeldAction } from "@/lib/held-actions";
import { useWide } from "@/lib/hooks";
import { enterChoice, markOf, PASS_TIMING, type PassMark } from "@/lib/pass";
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

/**
 * Die Knöpfe der Urteile: am Rechner in einer Zeile, am Handy drei gleich breite von 56 px mit dem Symbol über der
 * Beschriftung (wie die Entscheidungsleiste des Eingangs).
 */
const VERDICT_BUTTON =
  "max-lg:h-14 max-lg:min-w-0 max-lg:flex-1 max-lg:flex-col max-lg:gap-1 max-lg:rounded-xl max-lg:px-2 max-lg:font-semibold max-lg:text-[12.5px] max-lg:[&_svg]:size-5";

/**
 * Die Höhe der Bühne am Rechner je Typ (`--stage-height`, siehe `STAGE_SIZE`): das Fenster abzüglich dessen, was über und
 * unter ihr steht (Kopf mit Fortschritt und Notiz, Varianten, Urteile, Ränder) und was der Viewer selbst um sie hat.
 */
const STAGE_HEIGHT: Record<CastEntry["type"], string> = {
  image: "lg:[--stage-height:calc(100dvh-27rem)]",
  model: "lg:[--stage-height:calc(100dvh-26rem)]",
  video: "lg:[--stage-height:calc(100dvh-28rem)]",
  text: "lg:[--stage-height:calc(100dvh-27rem)]",
  audio: "",
  other: "lg:[--stage-height:calc(100dvh-27rem)]",
};

/** Der Satz zu einem Urteil des Durchgangs („Gewählt: #2“). */
export const markLabel = (t: TFunction, mark: PassMark) =>
  t(`pass.verdict.${mark.verdict}`, { number: mark.number });

/**
 * Ein Asset im Durchgang (ADR 0025, Abschnitt 4): Name, Pfad im Spiel, Notiz (zwei Zeilen, aufklappbar), die große Ansicht
 * (Ton mit Wellenform, sonst der Viewer der Seite des Assets, #353), die Varianten („Bisher“, die Kandidaten des Laufs der
 * aktuellen Version mit dem Favoriten, ohne Lauf „Aktuell“ und die Zahl der Läufe), die Urteile und ihre Tasten. Hängt je
 * Asset neu ein (`key`): Auswahl und Wiedergabe beginnen frisch, mit `autoplay` spielt der Ton sofort (ein Video nie von
 * selbst).
 *
 * Varianten: Beim Ton spielt jede Wahl sofort; bei 3D, Video und Text zeigt sie die Version oder den Kandidaten. Beim Bild
 * schaltet „Bisher“ (`B`) den Schieberegler mit Bisher und der aktuellen Version ein und wieder aus, zurück zu dem, was
 * vorher gewählt war.
 *
 * Tasten: Leertaste abspielen (Ton und Video), `B` bisher, `1`–`9` Kandidat (ohne Lauf `1` die aktuelle Version), Enter
 * Passt bzw. „#n nehmen“, `X` Keiner passt, `C` kommentieren, Pfeile blättern (`onStep`). Ein Urteil meldet `onJudged`. Die
 * Zeile der Tasten nennt nur, was beim Asset etwas tut. Die Urteilstasten (Enter, `X`, `C`) gelten erst
 * `PASS_TIMING.verdictKeyDelayMs` nach dem Erscheinen des Assets (`data-keys="on"`): Zwei schnelle Enter beurteilten sonst das
 * nächste ungesehen (ADR 0025, Nachtrag). Die Knöpfe gelten sofort.
 *
 * Am Handy (unter `lg`, ADR 0015) stehen unten am Rand drei Knöpfe von 56 px (Passt, Andere, Keiner passt), darüber die
 * Varianten als Leiste. „Andere“ öffnet die anderen Kandidaten des Laufs zum Nehmen in einem Blatt, darunter Kommentieren.
 * Die Zeile der Tasten fehlt dort.
 */
export function PassAsset({
  project,
  synced,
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
  onSheetChange,
}: {
  project: string;
  /** Ohne Abgleich weiß Kiste nicht, was im Spiel ist: Dann fehlt „nicht im Spiel“. */
  synced: boolean;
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
  /** Meldet, ob das Blatt „Andere“ offen ist: Solange gehört ihm `Esc`, und die Tasten der Seite ruhen. */
  onSheetChange?: (open: boolean) => void;
}) {
  const { t } = useTranslation();
  const wide = useWide();
  const [variant, setVariant] = useState<PassVariant>("current");
  /** Beim Bild: was vor dem Schieberegler gewählt war; `B` kehrt dorthin zurück. */
  const [beforeSlider, setBeforeSlider] = useState<PassVariant>("current");
  const [playToken, setPlayToken] = useState(autoplay ? 1 : 0);
  const [dialog, setDialog] = useState<"none" | "comment">();
  /** Das Blatt „Andere“ am Handy (offen ist es nur unter `lg`). */
  const [others, setOthers] = useState(false);
  const sheetOpen = others && !wide;
  const sheetId = useId();
  const othersButton = useRef<HTMLButtonElement>(null);
  /** Schließt das Blatt mit „Abbrechen“ oder `Esc`, geht der Fokus zurück auf „Andere“. */
  const refocusOthers = useRef(false);
  const closeOthers = () => {
    refocusOthers.current = true;
    setOthers(false);
  };
  const audio = useRef<HTMLAudioElement | null>(null);
  const stage = useRef<HTMLDivElement>(null);
  const sheet = useRef<HTMLFieldSetElement>(null);
  const name = useRef<HTMLHeadingElement>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: nur beim Einhängen (je Asset neu, `key`)
  useEffect(() => {
    if (focus) name.current?.focus({ preventScroll: true });
  }, []);
  // Die Urteilstasten gelten erst kurz nach dem Erscheinen (je Asset neu, `key`).
  const [keysOn, setKeysOn] = useState(() => PASS_TIMING.verdictKeyDelayMs <= 0);
  useEffect(() => {
    if (keysOn) return;
    const timer = setTimeout(() => setKeysOn(true), PASS_TIMING.verdictKeyDelayMs);
    return () => clearTimeout(timer);
  }, [keysOn]);
  /** Eine Urteilstaste: vor `keysOn` ohne Wirkung. */
  const verdictKey = (handler: () => void) => () => {
    if (keysOn) handler();
  };
  // Das Blatt fängt den Fokus nicht ein; er geht auf seine erste Schaltfläche und danach zurück auf „Andere“. Nach einem
  // Klick legt die Seite den Fokus auf den Namen (`refocus`); der Effekt kommt danach.
  useEffect(() => {
    if (sheetOpen) sheet.current?.querySelector("button")?.focus({ preventScroll: true });
    else if (refocusOthers.current) {
      refocusOthers.current = false;
      othersButton.current?.focus({ preventScroll: true });
    }
    onSheetChange?.(sheetOpen);
  }, [sheetOpen, onSheetChange]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: nur beim Aushängen (das nächste Asset beginnt ohne Blatt)
  useEffect(() => () => onSheetChange?.(false), []);
  const isAudio = entry.type === "audio";
  const isVideo = entry.type === "video";
  const isImage = entry.type === "image";
  // Ein Video ist nur zu spielen, wenn der Viewer einen Player zeigt (nicht seine Dateiinfo, wenn der Browser die Datei
  // nicht kann).
  const [hasPlayer, setHasPlayer] = useState(false);
  useEffect(() => {
    const element = stage.current;
    if (!isVideo || !element) return;
    const check = () => setHasPlayer(element.querySelector("video") !== null);
    check();
    const observer = new MutationObserver(check);
    observer.observe(element, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, [isVideo]);
  const playable = isAudio || (isVideo && hasPlayer);
  const run = entry.currentRun;
  const set = useQuery({ ...candidateSetQuery(run?.id ?? ""), enabled: run !== null });
  const candidates = run ? (set.data?.candidates ?? []) : [];

  const play = () => setPlayToken((token) => token + 1);
  const choose = (next: PassVariant) => {
    setVariant(next);
    if (isAudio) play();
  };
  const compare = () => {
    if (isImage && variant === "old") {
      setVariant(beforeSlider);
      return;
    }
    if (variant !== "old") setBeforeSlider(variant);
    choose("old");
  };
  const toggle = () => {
    if (isVideo) {
      // Das Video des Viewers; mit der Maus bleibt dessen Player die Bedienung.
      const video = stage.current?.querySelector("video");
      if (!video) return;
      // Kann der Browser die Datei nicht abspielen, sagt es der Viewer; hier bleibt es still.
      if (video.paused) video.play().catch(() => {});
      else video.pause();
      return;
    }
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
  const take = (number: number) => {
    setOthers(false);
    judged(verdicts.take(entry, number));
  };

  const variantLabel = (v: PassVariant) =>
    v === "old"
      ? t("pass.compare", { version: entry.compareVersion })
      : v === "current"
        ? t("pass.current", { version: entry.currentVersion })
        : t("pass.candidate", { number: v });
  const agent = entry.creator?.name ?? t("sets.agent");
  // Die Kandidaten mit eigener Taste; ohne Lauf ist `1` die aktuelle Version.
  const keyed = candidates.filter((c) => c.number >= 1 && c.number <= 9);
  // Beim Ton spielen die Varianten, sonst zeigen sie; beim Bild schaltet `B` den Schieberegler.
  const keys = isAudio
    ? {
        compare: "pass.keys.compare",
        candidate: "pass.keys.candidate",
        current: "pass.keys.current",
      }
    : {
        compare: isImage ? "pass.keys.compareSlider" : "pass.keys.compareShow",
        candidate: "pass.keys.candidateShow",
        current: "pass.keys.currentShow",
      };
  const shortcuts: Shortcut[] = [
    ...(playable ? [{ key: " ", description: "pass.keys.play", handler: toggle }] : []),
    ...(entry.compareVersion !== null
      ? [{ key: "b", description: keys.compare, handler: compare }]
      : []),
    ...(run
      ? keyed.map((c) => ({
          key: String(c.number),
          description: keys.candidate,
          handler: () => choose(c.number),
        }))
      : [{ key: "1", description: keys.current, handler: () => choose("current") }]),
    ...(mayWrite
      ? [
          { key: "Enter", description: "pass.keys.enter", handler: verdictKey(enter) },
          {
            key: "x",
            description: "pass.keys.none",
            handler: verdictKey(() => setDialog("none")),
          },
        ]
      : []),
    ...(mayComment
      ? [
          {
            key: "c",
            description: "pass.keys.comment",
            handler: verdictKey(() => setDialog("comment")),
          },
        ]
      : []),
    { key: "ArrowLeft", description: "pass.keys.previous", handler: () => onStep(-1) },
    { key: "ArrowRight", description: "pass.keys.next", handler: () => onStep(1) },
  ];
  // Solange das Blatt offen ist, ruhen die Tasten des Assets dahinter; `Esc` schließt es.
  useShortcuts(
    sheetOpen
      ? [{ key: "Escape", description: "pass.keys.closeOthers", handler: closeOthers }]
      : shortcuts,
  );

  /** Ein Schalter der Varianten: gewählt (`aria-pressed`), mit Taste. In der Leiste am Handy behält er seine Breite. */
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
      className={cn("max-lg:shrink-0", variant === v && "ring-1 ring-foreground")}
      onClick={() => (v === "old" ? compare() : choose(v))}
    >
      {key && <Kbd quiet>{key}</Kbd>}
      {label}
    </Button>
  );
  const favoriteMark = (
    <span className="inline-flex items-center gap-0.5 text-amber-700 dark:text-amber-300">
      <StarIcon className="size-3 fill-current" aria-hidden />
      {t("cast.details.favorite")}
    </span>
  );
  // Im Blatt „Andere“ die Kandidaten außer der Wahl: Die bestätigt „Passt“.
  const otherCandidates = run ? candidates.filter((c) => c.number !== run.pick) : [];

  const { usage } = entry;
  return (
    <article
      aria-labelledby="pass-asset-name"
      data-slot="pass-asset"
      data-keys={keysOn ? "on" : "off"}
      className="grid min-w-0 gap-4 max-lg:flex max-lg:flex-col"
    >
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
          <code className="break-all font-mono text-muted-foreground text-xs">
            {usageLabel(usage.path, usage.consumer)}
          </code>
        ) : (
          synced && <span className="text-muted-foreground text-xs">{t("cast.notInGame")}</span>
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
        // Am Rechner ist ein Asset ein Bildschirm: Name, Bühne, Varianten und Urteile passen in ein Fenster (ab 900 px Höhe)
        // ohne Scrollen. Die Bühne bekommt die Höhe, die neben ihnen bleibt (`STAGE_SIZE` liest `--stage-height`); was der
        // Viewer über oder unter ihr hat (Werkzeugleiste, Knöpfe des Videos), geht davon ab.
        <div
          ref={stage}
          data-slot="pass-stage"
          data-variant={String(variant)}
          className={cn("min-w-0", STAGE_HEIGHT[entry.type])}
        >
          <ViewStage entry={entry} variant={variant} slider={isImage && variant === "old"} />
        </div>
      )}

      {/* Am Handy klebt dieser Teil unten am Rand (wie die Leiste der Auswahl), gepolstert um den Home-Balken. */}
      <div
        data-slot="pass-bar"
        className="grid min-w-0 gap-4 max-lg:sticky max-lg:mt-auto max-lg:-bottom-[max(1rem,env(safe-area-inset-bottom))] max-lg:z-10 max-lg:-mx-4 max-lg:-mb-[max(1rem,env(safe-area-inset-bottom))] max-lg:gap-2 max-lg:border-t max-lg:bg-card max-lg:px-4 max-lg:pt-2.5 max-lg:pb-[max(0.875rem,env(safe-area-inset-bottom))]"
      >
        <fieldset className="relative flex min-w-0 flex-wrap items-center gap-1.5 max-lg:flex-nowrap max-lg:overflow-x-auto">
          <legend className="sr-only">{t("pass.variants")}</legend>
          {entry.compareVersion === null ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled
              data-variant="old"
              className="max-lg:shrink-0"
            >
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
                    {c.number === run.favorite && favoriteMark}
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
              className="inline-flex shrink-0 items-center px-1 text-sm underline-offset-3 hover:underline max-lg:min-h-11"
            >
              {t("cast.runs", { count: entry.runs })}
            </Link>
          )}
        </fieldset>

        {(mayWrite || mayComment) && (
          <fieldset className="relative flex min-w-0 flex-wrap items-center gap-2">
            <legend className="sr-only">{t("cast.verdict.label", { name: entry.name })}</legend>
            {mayWrite && (
              <Button type="button" className={VERDICT_BUTTON} onClick={enter}>
                <Kbd quiet>↵</Kbd>
                <CheckIcon />
                {choice.kind === "take"
                  ? t("pass.take", { number: choice.number })
                  : t("cast.verdict.pass")}
              </Button>
            )}
            {mayWrite && (
              <Button
                ref={othersButton}
                type="button"
                variant="outline"
                aria-expanded={sheetOpen}
                aria-controls={sheetOpen ? sheetId : undefined}
                className={cn(VERDICT_BUTTON, "lg:hidden")}
                onClick={() => setOthers(true)}
              >
                <LayersIcon />
                {t("pass.others")}
              </Button>
            )}
            {mayWrite && (
              <Button
                type="button"
                variant="outline"
                className={VERDICT_BUTTON}
                onClick={() => setDialog("none")}
              >
                <Kbd quiet>X</Kbd>
                <XIcon />
                {t("pass.none")}
              </Button>
            )}
            {/* Mit Urteilen steht Kommentieren am Handy im Blatt „Andere“: Unten sind es drei Knöpfe. */}
            {mayComment && (
              <Button
                type="button"
                variant="outline"
                className={cn(VERDICT_BUTTON, mayWrite && "max-lg:hidden")}
                onClick={() => setDialog("comment")}
              >
                <Kbd quiet>C</Kbd>
                <MessageSquareIcon />
                {t("cast.verdict.comment")}
              </Button>
            )}
            {/* Am Handy über den Knöpfen, am Rechner dahinter. */}
            {mark && (
              <span
                data-slot="pass-mark"
                className="text-muted-foreground text-sm max-lg:order-first max-lg:basis-full max-lg:text-xs"
              >
                {t("pass.yourVerdict", { verdict: markLabel(t, mark) })}
              </span>
            )}
          </fieldset>
        )}
      </div>

      {sheetOpen && (
        <PhoneSheet id={sheetId} ref={sheet} label={t("pass.othersTitle")}>
          <div className="grid gap-2">
            <p aria-hidden className="font-semibold">
              {t("pass.othersTitle")}
            </p>
            {run ? (
              otherCandidates.map((c) => (
                <Button
                  key={c.number}
                  type="button"
                  variant="outline"
                  disabled={!takeable(c.number)}
                  className="justify-start"
                  onClick={() => take(c.number)}
                >
                  {t("pass.take", { number: c.number })}
                  {c.number === run.favorite && favoriteMark}
                </Button>
              ))
            ) : (
              <p className="text-muted-foreground text-sm">{t("pass.noOthers")}</p>
            )}
            {mayComment && (
              <Button
                type="button"
                variant="outline"
                className="justify-start"
                onClick={() => {
                  setOthers(false);
                  setDialog("comment");
                }}
              >
                <MessageSquareIcon />
                {t("cast.verdict.comment")}
              </Button>
            )}
            <Button type="button" variant="ghost" onClick={closeOthers}>
              {t("common.cancel")}
            </Button>
          </div>
        </PhoneSheet>
      )}

      {/* Für das Auge; zugänglich sind die Tasten über „?“ (die Übersicht der Seite). */}
      <p
        aria-hidden
        data-slot="pass-keys"
        className="flex flex-wrap gap-x-4 gap-y-1.5 border-t pt-3 text-muted-foreground text-xs max-lg:hidden"
      >
        {playable && (
          <span>
            <Kbd>{t("shortcuts.keys.space")}</Kbd> {t("pass.hint.play")}
          </span>
        )}
        {entry.compareVersion !== null && (
          <span>
            <Kbd>B</Kbd> {t(isImage ? "pass.hint.compareSlider" : "pass.hint.compare")}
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
