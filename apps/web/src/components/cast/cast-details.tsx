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
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { sessionSource } from "@/lib/asset-source";
import { candidateState, canTake } from "@/lib/candidates";
import type { CastEntry } from "@/lib/cast";
import { hardError } from "@/lib/errors";
import { cn } from "@/lib/utils";
import { mainFile } from "@/lib/version-info";

// Der aufgeklappte Teil einer Zeile der Besetzung (ADR 0025, Abschnitt 1) aus kleinen Teilen, die der Durchgang (#352)
// einzeln wiederverwendet: Versionen, Kandidaten des Laufs (mit „Nehmen“, #351), Notiz, Läufe.

/** Ein Link im aufgeklappten Teil: am Handy 44 px hoch und breit (Tippfläche). */
const LINK =
  "inline-flex items-center gap-1 underline-offset-3 hover:underline max-lg:min-h-11 max-lg:min-w-11";

/** Ein Abschnitt mit kleiner Überschrift (Versionen, Kandidaten, Läufe). */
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

/** `projekt/slug` als Teile. */
const refParts = (ref: string) => {
  const [project = "", slug = ""] = ref.split("/");
  return { project, slug };
};

/**
 * Lade- und Fehlerzustand eines Abschnitts: solange er lädt ein schmaler Platzhalter, bei einem Fehler die Meldung mit
 * „Erneut versuchen“; sonst `undefined`, und der Abschnitt zeigt seine Daten (ohne Daten nichts).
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
 * Die Versionen eines Assets, älteste zuerst, mit der Marke „Im Spiel“ an der Version, die das Spiel benutzt (`inGame`). Ton
 * spielt in der Zeile (der Knopf nennt das Asset: „Rakete v2 abspielen“), die übrigen Typen führen zur Version auf der Seite
 * des Assets.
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
  /** `projekt/asset` */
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
                <Badge className="bg-status-approved text-status-approved-fg">
                  {t("cast.details.inGame")}
                </Badge>
              )}
            </li>
          );
        })}
      </ul>
    </Strip>
  );
}

/** Favorit (Stern) bzw. Wahl eines Kandidaten als kleine Marke; `compact` zeigt nur das Zeichen (der Text bleibt für Screenreader). */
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
 * Die Kandidaten eines Sets als Links auf den Kandidaten auf der Seite des Sets; Favorit und Wahl sind gekennzeichnet. Bilder
 * und die übrigen Typen als Vorschau von 64 px (`Thumbnail` wie Bibliothek und Kandidaten-Raster, ohne Thumbnail das Symbol
 * des Typs) mit Nummer und Marke darauf, damit man sie mit dem Auge vergleicht; Ton als Knopf zum Abspielen mit Nummer.
 * Mit `onTake` steht unter jedem Kandidaten, den man nehmen kann (`canTake`, wie auf der Seite des Sets), „Nehmen“; in einem
 * Rohmaterial-Set dazu derselbe Hinweis wie dort.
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
  /** `projekt/set` */
  setRef: string;
  /** Name des Laufs (Überschrift). */
  name: string;
  /** Name des Assets, für die Knöpfe zum Abspielen („Rakete #2 abspielen“). */
  assetName: string;
  type: AssetType;
  favorite: number | null;
  pick: number | null;
  /** „Nehmen“ (ab Bearbeiter); ohne nur zum Ansehen. */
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
  /** „Nehmen“ unter einem Kandidaten, wenn es dort geht. */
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
                {/* Nummer und Marke liegen auf der Vorschau, unten links. */}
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

/** Ab so vielen Zeichen (oder mit Zeilenumbruch) ist die Notiz gekürzt und lässt sich aufklappen. */
const NOTE_SHORT = 140;

/** Die Notiz des Laufs bzw. der Version, auf zwei Zeilen gekürzt und aufklappbar. */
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

/** Die Läufe des Assets mit Links auf ihre Seiten (wie auf der Seite des Assets); ohne Läufe nichts. */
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
 * Der aufgeklappte Teil einer Zeile: die Urteile (`verdicts`, wenn sie nicht schon an der Zeile stehen), Versionen (die im
 * Spiel markiert), die Kandidaten des Laufs der aktuellen Version mit „Nehmen“ (`onTake`), die Notiz und die Läufe. Ein
 * wartendes Set ohne Ziel zeigt seine eigenen Kandidaten und seine Beschreibung.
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
  /** „Nehmen“ an einem Kandidaten (ab Bearbeiter). */
  onTake?: (number: number) => void;
}) {
  const { t } = useTranslation();
  const run = entry.currentRun;
  return (
    <section
      id={id}
      aria-label={t("cast.historyOf", { name: entry.name })}
      className="col-span-full grid min-w-0 gap-3 rounded-xl bg-secondary/60 p-3"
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
