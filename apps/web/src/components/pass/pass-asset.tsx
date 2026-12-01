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

/** The verdict buttons: on desktop in one row centred below the stage, on phones see `PHONE_VERDICT_KEY`. */
const VERDICT_KEY = cn("lg:min-w-40", PHONE_VERDICT_KEY);

/**
 * A variant's preview in the filmstrip: its thumbnail (`thumb-256`), for audio otherwise the version's waveform, without
 * either the type icon. `assetId` and `number` identify the version (for a candidate the set's ID).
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

/** The thumbnail of the "Before" version (the cast entry only names the current one's). */
function useOldThumbnail(entry: CastEntry) {
  const number = entry.compareVersion;
  const renditions = useQuery({
    ...renditionsQuery(entry.assetId, number ?? 0),
    enabled: number !== null && entry.type !== "audio",
  });
  return renditions.data?.items.find((r) => r.kind === "thumb-256")?.sha256 ?? null;
}

/**
 * An asset in the pass (ADR 0025, section 4; ADR 0029, section 5): name, path in game, note (two lines, expandable), the
 * large view on the stage (audio with waveform, otherwise the asset page's viewer), the variants as a filmstrip
 * ("Before", the candidates of the current version's run with the favorite, without a run "Current" and the number of
 * runs), below it the shell's verdict buttons. Remounts per asset (`key`): selection and playback start fresh, with
 * `autoplay` audio plays immediately (video never on its own).
 *
 * Variants: for audio every choice plays immediately; for 3D, video and text it shows the version or candidate. For
 * images "Before" (`B`) toggles the slider with Before and the current version on and off, back to what was selected
 * before.
 *
 * Keys: Space plays (audio and video), `B` before, `1`–`9` candidate (without a run `1` is the current version), Enter
 * Fits or "Take #n", `X` None fit, `C` comment, arrows page (`onStep`). `onJudged` reports a verdict. The key overview
 * (`?`) only lists what does something on the asset. The verdict keys (Enter, `X`, `C`) only apply
 * `PASS_TIMING.verdictKeyDelayMs` after the asset appears (`data-keys="on"`): otherwise two quick Enters would judge the
 * next one unseen (ADR 0025, addendum). The buttons apply immediately.
 *
 * On phones (below `lg`, ADR 0015) three 56 px buttons sit at the bottom edge (Fits, Others, None fit), with the
 * variants as a bar above them. "Others" opens the run's other candidates for taking in a sheet, with Comment below.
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
  /** Without a sync Kiste does not know what is in game: then "not in game" is missing. */
  synced: boolean;
  entry: CastEntry;
  /** On mount focus goes to the name (after a change; keys then belong to the page). */
  focus: boolean;
  autoplay: boolean;
  /** The verdict the asset already has in this pass. */
  mark: PassMark | undefined;
  /**
   * The mark of the verdict just given here, drawn until the pass moves on (`PASS_TIMING.markDrawMs`). Meanwhile
   * verdicts are paused: the asset has been judged.
   */
  drawing?: "ring" | "cross";
  verdicts: Verdicts;
  mayWrite: boolean;
  mayComment: boolean;
  onJudged: (mark: PassMark) => void;
  onStep: (direction: 1 | -1) => void;
  /** Reports whether the "Others" sheet is open: meanwhile it owns `Esc`, and the page's keys are paused. */
  onSheetChange?: (open: boolean) => void;
}) {
  const { t } = useTranslation();
  const wide = useWide();
  const [variant, setVariant] = useState<PassVariant>("current");
  /** For images: what was selected before the slider; `B` returns there. */
  const [beforeSlider, setBeforeSlider] = useState<PassVariant>("current");
  const [playToken, setPlayToken] = useState(autoplay ? 1 : 0);
  const [dialog, setDialog] = useState<"none" | "comment">();
  /** The "Others" sheet on phones (only open below `lg`). */
  const [others, setOthers] = useState(false);
  const sheetOpen = others && !wide;
  const sheetId = useId();
  const othersButton = useRef<HTMLButtonElement>(null);
  /** If the sheet closes with "Cancel" or `Esc`, focus returns to "Others". */
  const refocusOthers = useRef(false);
  const closeOthers = () => {
    refocusOthers.current = true;
    setOthers(false);
  };
  const audio = useRef<HTMLAudioElement | null>(null);
  const stage = useRef<HTMLDivElement>(null);
  const sheet = useRef<HTMLFieldSetElement>(null);
  const name = useRef<HTMLHeadingElement>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: only on mount (remounted per asset, `key`)
  useEffect(() => {
    if (focus) name.current?.focus({ preventScroll: true });
  }, []);
  // The verdict keys only apply shortly after the asset appears (remounted per asset, `key`).
  const [keysOn, setKeysOn] = useState(() => PASS_TIMING.verdictKeyDelayMs <= 0);
  useEffect(() => {
    if (keysOn) return;
    const timer = setTimeout(() => setKeysOn(true), PASS_TIMING.verdictKeyDelayMs);
    return () => clearTimeout(timer);
  }, [keysOn]);
  /** A verdict key: no effect before `keysOn` and while the mark of the verdict just given is being drawn. */
  const verdictKey = (handler: () => void) => () => {
    if (keysOn && !drawing) handler();
  };
  /** A verdict button: applies immediately, except while the mark is being drawn (the asset is already judged). */
  const verdictButton = (handler: () => void) => () => {
    if (!drawing) handler();
  };
  // The sheet does not trap focus; it goes to its first button and afterwards back to "Others". After a click the page
  // puts focus on the name (`refocus`); the effect runs after that.
  useEffect(() => {
    if (sheetOpen) sheet.current?.querySelector("button")?.focus({ preventScroll: true });
    else if (refocusOthers.current) {
      refocusOthers.current = false;
      othersButton.current?.focus({ preventScroll: true });
    }
    onSheetChange?.(sheetOpen);
  }, [sheetOpen, onSheetChange]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: only on unmount (the next asset starts without a sheet)
  useEffect(() => () => onSheetChange?.(false), []);
  const isAudio = entry.type === "audio";
  const isVideo = entry.type === "video";
  const isImage = entry.type === "image";
  // A video is only playable if the viewer shows a player (not its file info when the browser cannot play the file).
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
      // The viewer's video; with the mouse its player remains the control.
      const video = stage.current?.querySelector("video");
      if (!video) return;
      // If the browser cannot play the file, the viewer says so; stay silent here.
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
  // The candidates with their own key; without a run `1` is the current version.
  const keyed = candidates.filter((c) => c.number >= 1 && c.number <= 9);
  // For audio the variants play, otherwise they show; for images `B` toggles the slider.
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
  // While the sheet is open the asset's keys behind it are paused; `Esc` closes it.
  useShortcuts(
    sheetOpen
      ? [{ key: "Escape", description: "pass.keys.closeOthers", handler: closeOthers }]
      : shortcuts,
  );

  // The variants in the filmstrip: "Before" (disabled without a comparison), the run's candidates, without a run "Current".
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
  // With a run the strip has no "Current" frame: while nothing is selected the stage shows the current version, which
  // is the copy of the run's pick (otherwise of the favorite); that frame gets the white border.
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
  // In the "Others" sheet the candidates except the pick: "Fits" confirms that one.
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
      {/* `wrap-anywhere` and the track `minmax(0,1fr)`: a long name without spaces wraps instead of widening the column
          and thus the page (`break-words` does not lower the minimum width). */}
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

      {/* The marker stroke sits on the content (ADR 0029, section 5): complete when the asset has a verdict (paging
          back), drawn for the one just given until the pass moves on. On desktop an asset is one screen: this area gets
          what remains in the column beside name, filmstrip, buttons and progress (`h-0 basis-0 grow`, never from the
          content), the stage inside it the rest beside the viewer's toolbar (`useStageFit`). The minimum height lets a
          very short window scroll instead of squashing the stage. */}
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

      {/* On phones this part sticks to the bottom edge (like the selection bar), padded around the home indicator. In
          short landscape only the button row sticks, the filmstrip scrolls along (`contents`, `SHORT_PHONE_BAR`). */}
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
            {/* With verdicts, Comment sits in the "Others" sheet on phones: at the bottom there are three buttons. */}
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
            {/* On phones above the buttons, on desktop after them. */}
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
