import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { MessageSquareIcon, StarIcon } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { blobUrl, candidateSetQuery, renditionsQuery } from "@/api";
import { TYPE_ICONS } from "@/components/asset-badges";
import { VersionWaveform } from "@/components/asset-card";
import { STAGE_SLOT, useStageFit } from "@/components/asset-detail/viewer-ui";
import { CastNote } from "@/components/cast/cast-details";
import { VerdictDialogs } from "@/components/cast/verdict-actions";
import type { Verdicts } from "@/components/cast/verdicts";
import { Filmstrip, type FilmstripItem } from "@/components/pass/filmstrip";
import { AudioStage, type PassVariant, ViewStage } from "@/components/pass/pass-stage";
import { useStageBox, VerdictMark } from "@/components/pass/verdict-mark";
import { PhoneSheet } from "@/components/phone-sheet";
import { useShortcuts } from "@/components/shortcuts";
import { Button } from "@/components/ui/button";
import { PHONE_VERDICT_KEY, SHORT_PHONE_BAR, VerdictKey } from "@/components/ui/verdict-key";
import { candidateState, canTake } from "@/lib/candidates";
import { type CastEntry, castUsageLabel } from "@/lib/cast";
import type { HeldAction } from "@/lib/held-actions";
import { useWide } from "@/lib/hooks";
import {
  enterChoice,
  markLabel,
  markOf,
  PASS_TIMING,
  type PassMark,
  verdictMarkKind,
} from "@/lib/pass";
import type { Shortcut } from "@/lib/shortcuts";
import { cn } from "@/lib/utils";

/** Die Urteilstasten: am Rechner in einer Zeile mittig unter der Bühne, am Handy siehe `PHONE_VERDICT_KEY`. */
const VERDICT_KEY = cn("lg:min-w-40", PHONE_VERDICT_KEY);

/**
 * Die Vorschau einer Variante im Filmstreifen: ihr Thumbnail (`thumb-256`), beim Ton sonst die Wellenform der Version,
 * ohne beides das Symbol des Typs. `assetId` und `number` sind die Version (bei einem Kandidaten die ID des Sets).
 */
export function VariantPreview({
  type,
  assetId,
  number,
  thumbnail,
}: {
  type: CastEntry["type"];
  assetId: string;
  number: number;
  thumbnail: string | null;
}) {
  const [failed, setFailed] = useState<string>();
  const Icon = TYPE_ICONS[type];
  return (
    <>
      {thumbnail && failed !== thumbnail ? (
        <img
          src={blobUrl(thumbnail)}
          alt=""
          loading="lazy"
          decoding="async"
          onError={() => setFailed(thumbnail)}
          className="absolute inset-0 size-full object-cover"
        />
      ) : (
        <Icon className="size-4" aria-hidden />
      )}
      {type === "audio" && (
        <VersionWaveform
          assetId={assetId}
          number={number}
          thumbnail={thumbnail}
          className="inset-0 px-1 py-[18%]"
        />
      )}
    </>
  );
}

/** Das Thumbnail der Version „Bisher“ (der Eintrag der Besetzung nennt nur das der aktuellen). */
function useOldThumbnail(entry: CastEntry) {
  const number = entry.compareVersion;
  const renditions = useQuery({
    ...renditionsQuery(entry.assetId, number ?? 0),
    enabled: number !== null && entry.type !== "audio",
  });
  return renditions.data?.items.find((r) => r.kind === "thumb-256")?.sha256 ?? null;
}

/**
 * Ein Asset im Durchgang (ADR 0025, Abschnitt 4; ADR 0029, Abschnitt 5): Name, Pfad im Spiel, Notiz (zwei Zeilen,
 * aufklappbar), die große Ansicht auf der Bühne (Ton mit Wellenform, sonst der Viewer der Seite des Assets, #353), die
 * Varianten als Filmstreifen („Bisher“, die Kandidaten des Laufs der aktuellen Version mit dem Favoriten, ohne Lauf
 * „Aktuell“ und die Zahl der Läufe), darunter die Urteilstasten der Hülle. Hängt je Asset neu ein (`key`): Auswahl und
 * Wiedergabe beginnen frisch, mit `autoplay` spielt der Ton sofort (ein Video nie von selbst).
 *
 * Varianten: Beim Ton spielt jede Wahl sofort; bei 3D, Video und Text zeigt sie die Version oder den Kandidaten. Beim Bild
 * schaltet „Bisher“ (`B`) den Schieberegler mit Bisher und der aktuellen Version ein und wieder aus, zurück zu dem, was
 * vorher gewählt war.
 *
 * Tasten: Leertaste abspielen (Ton und Video), `B` bisher, `1`–`9` Kandidat (ohne Lauf `1` die aktuelle Version), Enter
 * Passt bzw. „#n nehmen“, `X` Keiner passt, `C` kommentieren, Pfeile blättern (`onStep`). Ein Urteil meldet `onJudged`. Die
 * Übersicht der Tasten (`?`) nennt nur, was beim Asset etwas tut. Die Urteilstasten (Enter, `X`, `C`) gelten erst
 * `PASS_TIMING.verdictKeyDelayMs` nach dem Erscheinen des Assets (`data-keys="on"`): Zwei schnelle Enter beurteilten sonst das
 * nächste ungesehen (ADR 0025, Nachtrag). Die Knöpfe gelten sofort.
 *
 * Am Handy (unter `lg`, ADR 0015) stehen unten am Rand drei Knöpfe von 56 px (Passt, Andere, Keiner passt), darüber die
 * Varianten als Leiste. „Andere“ öffnet die anderen Kandidaten des Laufs zum Nehmen in einem Blatt, darunter Kommentieren.
 */
export function PassAsset({
  project,
  synced,
  entry,
  focus,
  autoplay,
  mark,
  drawing,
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
  /** Beim Einhängen geht der Fokus auf den Namen (nach einem Wechsel; Tasten gehören danach der Seite). */
  focus: boolean;
  autoplay: boolean;
  /** Das Urteil, das das Asset in diesem Durchgang schon hat. */
  mark: PassMark | undefined;
  /**
   * Das Zeichen des eben hier gefällten Urteils, das gezogen wird, bis der Durchgang weiterschaltet
   * (`PASS_TIMING.markDrawMs`). Solange ruhen die Urteile: Das Asset ist beurteilt.
   */
  drawing?: "ring" | "cross";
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
  /** Eine Urteilstaste: vor `keysOn` und während das Zeichen des eben gefällten Urteils gezogen wird ohne Wirkung. */
  const verdictKey = (handler: () => void) => () => {
    if (keysOn && !drawing) handler();
  };
  /** Ein Urteilsknopf: gilt sofort, nur nicht, während das Zeichen gezogen wird (das Asset ist schon beurteilt). */
  const verdictButton = (handler: () => void) => () => {
    if (!drawing) handler();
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
  const oldThumbnail = useOldThumbnail(entry);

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

  // Die Varianten im Filmstreifen: „Bisher“ (gesperrt ohne Vergleich), die Kandidaten des Laufs, ohne Lauf „Aktuell“.
  const variants: (FilmstripItem & { variant: PassVariant })[] = [
    entry.compareVersion === null
      ? { id: "old", variant: "old", number: "B", name: t("pass.noCompare"), disabled: true }
      : {
          id: "old",
          variant: "old",
          number: "B",
          caption: `v${entry.compareVersion}`,
          name: variantLabel("old"),
          keys: "b",
          preview: (
            <VariantPreview
              type={entry.type}
              assetId={entry.assetId}
              number={entry.compareVersion}
              thumbnail={oldThumbnail}
            />
          ),
        },
    ...(run
      ? candidates.map((c) => ({
          id: String(c.number),
          variant: c.number,
          number: String(c.number),
          name:
            c.number === run.favorite
              ? t("pass.candidateFavorite", { number: c.number, agent })
              : t("pass.candidate", { number: c.number }),
          favorite: c.number === run.favorite,
          keys: c.number <= 9 ? String(c.number) : undefined,
          preview: (
            <VariantPreview
              type={entry.type}
              assetId={run.id}
              number={c.number}
              thumbnail={c.thumbnailSha256}
            />
          ),
        }))
      : [
          {
            id: "current",
            variant: "current" as const,
            number: "1",
            caption: entry.currentVersion === null ? undefined : `v${entry.currentVersion}`,
            name: variantLabel("current"),
            keys: "1",
            preview: entry.currentVersion !== null && (
              <VariantPreview
                type={entry.type}
                assetId={entry.assetId}
                number={entry.currentVersion}
                thumbnail={entry.thumbnailSha256}
              />
            ),
          },
        ]),
  ];
  // Mit einem Lauf gibt es im Streifen kein Stück „Aktuell“: Solange nichts gewählt ist, zeigt die Bühne die aktuelle
  // Version, und die ist die Kopie der Wahl des Laufs (sonst des Favoriten); dieses Stück trägt den weißen Rahmen.
  const shown: PassVariant =
    variant === "current" && run ? (run.pick ?? run.favorite ?? "current") : variant;
  const film = variants.map((item) => ({
    ...item,
    selected: !item.disabled && shown === item.variant,
  }));
  const select = (id: string) => {
    const v = film.find((item) => item.id === id)?.variant;
    if (v === "old") compare();
    else if (v !== undefined) choose(v);
  };
  const favoriteMark = (
    <span className="inline-flex items-center gap-0.5 text-amber-700 dark:text-amber-300">
      <StarIcon className="size-3 fill-current" aria-hidden />
      {t("cast.details.favorite")}
    </span>
  );
  // Im Blatt „Andere“ die Kandidaten außer der Wahl: Die bestätigt „Passt“.
  const otherCandidates = run ? candidates.filter((c) => c.number !== run.pick) : [];

  const { usage } = entry;
  const still = verdictMarkKind(mark);
  const marksHost = useRef<HTMLDivElement>(null);
  const fitContent = useRef<HTMLDivElement>(null);
  useStageFit(marksHost, fitContent);
  const stageBox = useStageBox(marksHost, still !== undefined || drawing !== undefined);
  return (
    <article
      aria-labelledby="pass-asset-name"
      data-slot="pass-asset"
      data-keys={keysOn ? "on" : "off"}
      className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-3 max-lg:flex max-lg:flex-col lg:flex lg:flex-1 lg:flex-col"
    >
      {/* `wrap-anywhere` und die Spur `minmax(0,1fr)`: Ein langer Name ohne Leerzeichen bricht um, statt die Spalte und damit
          die Seite zu verbreitern (`break-words` senkt die Mindestbreite nicht). */}
      <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-1">
        <h1
          ref={name}
          id="pass-asset-name"
          tabIndex={-1}
          className="wrap-anywhere type-page-title outline-none max-lg:text-2xl"
        >
          {entry.name}
        </h1>
        {usage.path ? (
          <code className="break-all font-mono text-muted-foreground text-xs">
            {castUsageLabel(usage)}
          </code>
        ) : (
          synced && <span className="text-muted-foreground text-xs">{t("cast.notInGame")}</span>
        )}
        <CastNote note={entry.note} />
      </div>

      {/* Das Fettstift-Zeichen liegt auf dem Inhalt (ADR 0029, Abschnitt 5): fertig, wenn das Asset ein Urteil hat
          (Zurückblättern), gezogen für das eben gefällte, bis der Durchgang weiterschaltet. Am Rechner ist ein Asset ein
          Bildschirm: Diese Fläche bekommt, was neben Name, Filmstreifen, Tasten und Fortschritt in der Spalte bleibt
          (`h-0 basis-0 grow`, nie aus dem Inhalt), die Bühne darin den Rest neben der Werkzeugleiste des Viewers
          (`useStageFit`). Die Mindesthöhe lässt ein sehr niedriges Fenster scrollen, statt die Bühne zu quetschen. */}
      <div
        ref={marksHost}
        className={cn(
          "relative min-w-0 lg:flex lg:h-0 lg:min-h-52 lg:grow lg:basis-0 lg:flex-col",
          STAGE_SLOT,
        )}
      >
        <div ref={fitContent} className={cn("min-w-0", isAudio && "lg:my-auto")}>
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
            <div
              ref={stage}
              data-slot="pass-stage"
              data-variant={String(variant)}
              className="min-w-0"
            >
              <ViewStage entry={entry} variant={variant} slider={isImage && variant === "old"} />
            </div>
          )}
        </div>
        {(still || drawing) && (
          <div
            aria-hidden
            data-slot="pass-marks"
            className="pointer-events-none absolute inset-0 z-[5] overflow-hidden"
            style={stageBox}
          >
            {drawing ? <VerdictMark kind={drawing} draw /> : still && <VerdictMark kind={still} />}
          </div>
        )}
      </div>

      {/* Am Handy klebt dieser Teil unten am Rand (wie die Leiste der Auswahl), gepolstert um den Home-Balken. Quer bei
          geringer Höhe klebt nur die Zeile der Tasten, der Filmstreifen scrollt mit (`contents`, `SHORT_PHONE_BAR`). */}
      <div
        data-slot="pass-bar"
        className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-3 max-lg:sticky max-lg:mt-auto max-lg:-bottom-[max(1rem,env(safe-area-inset-bottom))] max-lg:z-10 max-lg:-mx-4 max-lg:-mb-[max(1rem,env(safe-area-inset-bottom))] max-lg:gap-2 max-lg:border-t max-lg:bg-card max-lg:px-4 max-lg:pt-2.5 max-lg:pb-[max(0.875rem,env(safe-area-inset-bottom))] max-lg:[@media(max-height:30rem)]:contents"
      >
        <Filmstrip label={t("pass.variants")} items={film} onSelect={select}>
          {!run && entry.runs > 0 && (
            <Link
              to="/p/$project/a/$asset"
              params={{ project, asset: entry.slug }}
              className="inline-flex shrink-0 items-center rounded-sm px-2 text-sm text-stage-foreground underline-offset-3 outline-none hover:underline focus-visible:outline-solid focus-visible:outline-3 focus-visible:outline-ring max-lg:min-h-11"
            >
              {t("cast.runs", { count: entry.runs })}
            </Link>
          )}
        </Filmstrip>

        {(mayWrite || mayComment) && (
          <fieldset
            className={cn(
              "relative flex min-w-0 flex-wrap items-center justify-center gap-3 max-lg:gap-2",
              SHORT_PHONE_BAR,
            )}
          >
            <legend className="sr-only">{t("cast.verdict.label", { name: entry.name })}</legend>
            {mayWrite && (
              <VerdictKey
                verdict="pass"
                shortcut="↵"
                className={cn(VERDICT_KEY, "lg:min-w-48")}
                onClick={verdictButton(enter)}
              >
                {choice.kind === "take"
                  ? t("pass.take", { number: choice.number })
                  : t("cast.verdict.pass")}
              </VerdictKey>
            )}
            {mayWrite && (
              <VerdictKey
                ref={othersButton}
                verdict="other"
                aria-expanded={sheetOpen}
                aria-controls={sheetOpen ? sheetId : undefined}
                className={cn(VERDICT_KEY, "lg:hidden")}
                onClick={verdictButton(() => setOthers(true))}
              >
                {t("pass.others")}
              </VerdictKey>
            )}
            {mayWrite && (
              <VerdictKey
                verdict="none"
                shortcut="X"
                className={VERDICT_KEY}
                onClick={verdictButton(() => setDialog("none"))}
              >
                {t("pass.none")}
              </VerdictKey>
            )}
            {/* Mit Urteilen steht Kommentieren am Handy im Blatt „Andere“: Unten sind es drei Knöpfe. */}
            {mayComment && (
              <VerdictKey
                verdict="comment"
                shortcut="C"
                className={cn(VERDICT_KEY, mayWrite && "max-lg:hidden")}
                onClick={verdictButton(() => setDialog("comment"))}
              >
                {t("cast.verdict.comment")}
              </VerdictKey>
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
