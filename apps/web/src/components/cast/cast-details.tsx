import type { AssetType } from "@kiste/core";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { StarIcon } from "lucide-react";
import { type ReactNode, useState } from "react";
import { useTranslation } from "react-i18next";
import { assetRunsQuery, candidateSetQuery, versionsQuery } from "@/api";
import { Thumbnail } from "@/components/asset-card";
import { RunItem } from "@/components/asset-detail/runs-panel";
import { AudioPlayButton } from "@/components/audio-play-button";
import { ErrorState, LoadingState } from "@/components/states";

import { Button } from "@/components/ui/button";
import { HangTag } from "@/components/ui/hang-tag";
import { sessionSource } from "@/lib/asset-source";
import { candidateState, canTake } from "@/lib/candidates";
import type { CastEntry } from "@/lib/cast";
import { hardError } from "@/lib/errors";
import { cn } from "@/lib/utils";
import { mainFile } from "@/lib/version-info";

// The expanded part of a cast row (ADR 0025, section 1), made of small parts that the pass reuses individually:
// versions, candidates of the run (with "Take"), note, runs.

/** A link in the expanded part: 44 px tall and wide on phones (tap target). */
const LINK =
  "inline-flex items-center gap-1 underline-offset-3 hover:underline max-lg:min-h-11 max-lg:min-w-11";

/** A section with a small heading (versions, candidates, runs). */
function Strip({ label, children }: { label: string; children: ReactNode }) {
  return (
    <section aria-label={label} className="grid min-w-0 gap-1.5">
      <h4 className="font-semibold text-muted-foreground text-xs uppercase tracking-wider">
        {label}
      </h4>
      {children}
    </section>
  );
}

/** `project/slug` as parts. */
const refParts = (ref: string) => {
  const [project = "", slug = ""] = ref.split("/");
  return { project, slug };
};

/**
 * Loading and error state of a section: a slim placeholder while loading, on error the message with "Try again";
 * otherwise `undefined`, and the section shows its data (nothing without data).
 */
function stripState(
  query: {
    isPending: boolean;
    isError: boolean;
    error: Error | null;
    data?: unknown;
    refetch: () => unknown;
  },
  label: string,
) {
  if (query.isPending) {
    return (
      <Strip label={label}>
        <LoadingState rows={1} rowClassName="h-8" />
      </Strip>
    );
  }
  const { error, refetch } = query;
  if (error && hardError(query)) {
    return (
      <Strip label={label}>
        <ErrorState error={error} onRetry={() => void refetch()} />
      </Strip>
    );
  }
  return undefined;
}

/**
 * The versions of an asset, oldest first, with the "In game" badge on the version the game uses (`inGame`). Sound plays
 * in the row (the button names the asset: "Play Rocket v2"), the other types lead to the version on the asset
 * page.
 */
export function VersionStrip({
  assetId,
  assetRef,
  assetName,
  type,
  inGame,
  current,
}: {
  assetId: string;
  /** `project/asset` */
  assetRef: string;
  assetName: string;
  type: AssetType;
  inGame: number | null;
  current: number | null;
}) {
  const { t } = useTranslation();
  const versions = useQuery(versionsQuery(assetId));
  const { project, slug } = refParts(assetRef);
  const label = t("cast.details.versions");
  const state = stripState(versions, label);
  if (state) return state;
  if (!versions.data || versions.data.length === 0) return null;
  return (
    <Strip label={label}>
      <ul className="flex flex-wrap items-center gap-2">
        {versions.data.map((version) => {
          const number = `v${version.number}`;
          const file = mainFile(version);
          return (
            <li key={version.id} className="relative flex items-center gap-1.5">
              {type === "audio" && file ? (
                <>
                  <AudioPlayButton
                    name={`${assetName} ${number}`}
                    className="size-8 max-lg:size-11"
                    src={sessionSource(assetId, version.number).fileUrl(file.path)}
                  />
                  <span
                    className={cn("font-mono text-xs", version.number === current && "font-bold")}
                  >
                    {number}
                  </span>
                </>
              ) : (
                <Link
                  to="/p/$project/a/$asset"
                  params={{ project, asset: slug }}
                  search={{ v: version.number }}
                  className={cn(
                    LINK,
                    "font-mono text-xs",
                    version.number === current && "font-bold",
                  )}
                >
                  {number}
                </Link>
              )}
              {version.number === inGame && (
                <HangTag tone="game">{t("cast.details.inGame")}</HangTag>
              )}
            </li>
          );
        })}
      </ul>
    </Strip>
  );
}

/** Favorite (star) or pick of a candidate as a small badge; `compact` shows only the symbol (the text stays for screen readers). */
function CandidateMark({
  favorite,
  picked,
  compact = false,
}: {
  favorite: boolean;
  picked: boolean;
  compact?: boolean;
}) {
  const { t } = useTranslation();
  if (favorite) {
    return (
      <span className="inline-flex items-center gap-0.5 text-amber-700 dark:text-amber-300">
        <StarIcon className="size-3 fill-current" aria-hidden />
        <span className={cn(compact && "sr-only")}>{t("cast.details.favorite")}</span>
      </span>
    );
  }
  if (!picked) return null;
  return (
    <span className={cn("text-signal", compact && "sr-only")}>{t("cast.details.picked")}</span>
  );
}

/**
 * The candidates of a set as links to the candidate on the set page; favorite and pick are marked. Images and the other
 * types as a 64 px preview (`Thumbnail` like library and candidate grid, without a thumbnail the type icon) with number
 * and badge on it, for comparing by eye; sound as a play button with number. With `onTake`, "Take" appears below each
 * candidate that can be taken (`canTake`, as on the set page); in a raw set also the same hint as there.
 */
export function CandidateStrip({
  setId,
  setRef,
  name,
  assetName,
  type,
  favorite,
  pick,
  onTake,
}: {
  setId: string;
  /** `project/set` */
  setRef: string;
  /** Name of the run (heading). */
  name: string;
  /** Name of the asset, for the play buttons ("Play Rocket #2"). */
  assetName: string;
  type: AssetType;
  favorite: number | null;
  pick: number | null;
  /** "Take" (editor and up); without it view only. */
  onTake?: (number: number) => void;
}) {
  const { t } = useTranslation();
  const set = useQuery(candidateSetQuery(setId));
  const { project, slug } = refParts(setRef);
  const label = t("cast.details.candidates", { run: name });
  const state = stripState(set, label);
  if (state) return state;
  const data = set.data;
  if (!data || data.candidates.length === 0) return null;
  /** "Take" below a candidate, where possible. */
  const take = (number: number, may: boolean) =>
    onTake &&
    may && (
      <Button
        variant="outline"
        size="xs"
        aria-label={t("cast.verdict.takeLabel", { number })}
        onClick={() => onTake(number)}
      >
        {t("cast.verdict.take")}
      </Button>
    );
  return (
    <Strip label={label}>
      <ul className="flex flex-wrap items-start gap-2">
        {data.candidates.map((candidate) => {
          const file = mainFile(candidate);
          const isFavorite = candidate.number === favorite;
          const isPick = candidate.number === pick;
          const link = { project, set: slug };
          const search = { c: candidate.number, size: undefined };
          const takeButton = take(candidate.number, canTake(candidateState(data, candidate)));
          if (type === "audio") {
            return (
              <li
                key={candidate.id}
                className={cn(
                  "relative flex items-center gap-1 rounded-full p-0.5",
                  isPick && "ring-1 ring-signal",
                )}
              >
                {file && (
                  <AudioPlayButton
                    name={`${assetName} #${candidate.number}`}
                    className="size-8 max-lg:size-11"
                    src={sessionSource(setId, candidate.number).fileUrl(file.path)}
                  />
                )}
                <Link
                  to="/p/$project/sets/$set"
                  params={link}
                  search={search}
                  className={cn(LINK, "pr-1.5 font-mono text-xs")}
                >
                  #{candidate.number}
                  <CandidateMark favorite={isFavorite} picked={isPick} />
                </Link>
                {takeButton}
              </li>
            );
          }
          return (
            <li key={candidate.id} className="relative grid w-16 gap-1">
              <Link
                to="/p/$project/sets/$set"
                params={link}
                search={search}
                className={cn(
                  "relative grid overflow-hidden rounded-md ring-1 ring-foreground/10 outline-none focus-visible:ring-3 focus-visible:ring-ring",
                  isPick && "ring-2 ring-signal",
                )}
              >
                <Thumbnail sha256={candidate.thumbnailSha256} type={type} />
                {/* Number and badge sit on the preview, bottom left. */}
                <span className="absolute bottom-0.5 left-0.5 inline-flex items-center gap-0.5 rounded bg-card/90 px-1 font-mono text-[11px] leading-4">
                  #{candidate.number}
                  <CandidateMark favorite={isFavorite} picked={isPick} compact />
                </span>
              </Link>
              {takeButton}
            </li>
          );
        })}
      </ul>
      {onTake && data.raw && <p className="text-muted-foreground text-xs">{t("sets.raw.hint")}</p>}
    </Strip>
  );
}

/** From this many characters (or with a line break) the note is truncated and can be expanded. */
const NOTE_SHORT = 140;

/** The note of the run or version, truncated to two lines and expandable. */
export function CastNote({ note }: { note: string }) {
  const { t } = useTranslation();
  const [full, setFull] = useState(false);
  const text = note.trim();
  if (!text) return null;
  const long = text.length > NOTE_SHORT || text.includes("\n");
  return (
    <div className="grid min-w-0 justify-items-start gap-1">
      <p
        className={cn(
          "max-w-prose whitespace-pre-line break-words text-sm",
          long && !full && "line-clamp-2",
        )}
      >
        {text}
      </p>
      {long && (
        <Button variant="link" size="xs" className="px-0" onClick={() => setFull((old) => !old)}>
          {t(full ? "cast.details.less" : "cast.details.more")}
        </Button>
      )}
    </div>
  );
}

/** The asset's runs with links to their pages (as on the asset page); nothing without runs. */
export function CastRuns({ assetId }: { assetId: string }) {
  const { t } = useTranslation();
  const runs = useQuery(assetRunsQuery(assetId));
  const label = t("cast.details.runs");
  const state = stripState(runs, label);
  if (state) return state;
  if (!runs.data || runs.data.length === 0) return null;
  return (
    <Strip label={label}>
      <ul className="grid gap-2">
        {runs.data.map((run) => (
          <RunItem key={run.id} run={run} />
        ))}
      </ul>
    </Strip>
  );
}

/**
 * The expanded part of a row: the verdicts (`verdicts`, unless already on the row), versions (the one in game
 * marked), the candidates of the current version's run with "Take" (`onTake`), the note and the runs. A waiting set
 * without a target shows its own candidates and its description.
 */
export function CastDetails({
  entry,
  id,
  verdicts,
  onTake,
}: {
  entry: CastEntry;
  id?: string;
  verdicts?: ReactNode;
  /** "Take" on a candidate (editor and up). */
  onTake?: (number: number) => void;
}) {
  const { t } = useTranslation();
  const run = entry.currentRun;
  return (
    <section
      id={id}
      aria-label={t("cast.historyOf", { name: entry.name })}
      className="col-span-full grid min-w-0 gap-4 rounded-panel bg-secondary p-3 lg:p-4"
    >
      {verdicts}
      {entry.kind === "candidate_set" ? (
        <CandidateStrip
          setId={entry.assetId}
          setRef={entry.ref}
          name={entry.name}
          assetName={entry.name}
          type={entry.type}
          favorite={null}
          pick={null}
          onTake={onTake}
        />
      ) : (
        <>
          <VersionStrip
            assetId={entry.assetId}
            assetRef={entry.ref}
            assetName={entry.name}
            type={entry.type}
            inGame={entry.usage.state === "in_game" ? entry.usage.version : null}
            current={entry.currentVersion}
          />
          {run && (
            <CandidateStrip
              setId={run.id}
              setRef={run.ref}
              name={run.name}
              assetName={entry.name}
              type={entry.type}
              favorite={run.favorite}
              pick={run.pick}
              onTake={onTake}
            />
          )}
        </>
      )}
      <CastNote note={entry.note} />
      {entry.kind === "asset" && <CastRuns assetId={entry.assetId} />}
    </section>
  );
}
