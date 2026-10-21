import type { Asset, CandidateSetDetail } from "@kiste/api";
import { useQuery } from "@tanstack/react-query";
import { Link, useRouter } from "@tanstack/react-router";
import { cn } from "cn";
import {
  ChevronLeftIcon,
  ChevronUpIcon,
  Grid3x3Icon,
  MaximizeIcon,
  MinusIcon,
  PlusIcon,
  Rotate3dIcon,
  RotateCcwIcon,
  XIcon,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { candidateSetQuery } from "@/api";
import { ToolButton } from "@/components/asset-detail/viewer-ui";
import type { PointHandle } from "@/components/pins/pins-provider";
import { RoleNotice } from "@/components/role-notice";
import { CardRow } from "@/components/sets/finale/card-row";
import { DecisionPanel } from "@/components/sets/finale/decision-panel";
import { FinaleCard } from "@/components/sets/finale/finale-card";
import { FinalePoints } from "@/components/sets/finale/finale-points";
import { useImprove } from "@/components/sets/finale/use-improve";
import { usePointStore } from "@/components/sets/finale/use-point-store";
import { OriginTrail, SetSteps } from "@/components/sets/set-steps";
import { useShortcuts } from "@/components/shortcuts";
import { EmptyState, ErrorState, LoadingState } from "@/components/states";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { createCameraLink } from "@/lib/camera-link";
import { useCan } from "@/lib/can";
import { countMarks, openCandidates } from "@/lib/candidates";
import { type SharedView, zoomShared } from "@/lib/coupled-view";
import { pointsOf } from "@/lib/draft-points";
import { hardError } from "@/lib/errors";
import {
  compared,
  type FinaleSearch,
  MAX_COMPARED,
  MIN_COMPARED,
  parseFinaleNumbers,
  toggleCompared,
} from "@/lib/finale";
import { useFocusOnMount, useFocusReturn } from "@/lib/hooks";
import { ZOOM_STEP } from "@/lib/image-view";
import { isModel } from "@/lib/model-source";
import { LIGHT_PRESETS, type LightPreset } from "@/lib/model-view";
import { isText } from "@/lib/text-source";
import { viewableImage } from "@/lib/version-info";

/** Wo man an dieser Art Datei einen Punkt setzt (für den Hinweis über der Liste und den Knopf). */
function pointKind(set: Asset, candidate: Parameters<typeof isModel>[1]) {
  if (viewableImage(candidate)) return "image";
  if (isModel(set, candidate)) return "model";
  return isText(set, candidate) ? "text" : "other";
}

/**
 * Die Ansicht, sobald das Set geladen ist: links Kopf, Karten und Punkte, rechts die Entscheidung. Die Wahl „Bester“, die
 * Punkte und die Entscheidung brauchen `write` im Projekt (ADR 0008, F-72); ohne bleibt der Vergleich der Favoriten
 * (gekoppelter Zoom, 3D-Kamera), und die Kürzel `p`, `1` bis `4` und `⌘↵` gibt es nicht (das Panel hängt nicht ein).
 */
function FinaleView({
  set,
  detail,
  search,
  onSearchChange,
}: {
  set: Asset;
  detail: CandidateSetDetail;
  search: FinaleSearch;
  onSearchChange: (search: FinaleSearch, options?: { replace?: boolean }) => void;
}) {
  const { t } = useTranslation();
  const router = useRouter();
  const mayWrite = useCan(set.projectSlug, "write");
  const store = usePointStore();
  const improve = useImprove(set);
  const heading = useRef<HTMLHeadingElement>(null);
  const toolRef = useRef<PointHandle>(null);
  const [best, setBest] = useState<number>();
  const [coupled, setCoupled] = useState(true);
  const [shared, setShared] = useState<SharedView>();
  // Die 3D-Ansichten: Der Turntable läuft zu Beginn (so zeigt jede Karte ihr Modell von allen Seiten), die Kamera gehört allen.
  const [turntable, setTurntable] = useState(true);
  const [wireframe, setWireframe] = useState(false);
  const [lighting, setLighting] = useState<LightPreset>("studio");
  const [link, setLink] = useState(createCameraLink);
  const [announcement, setAnnouncement] = useState("");
  // Am Handy ist die Entscheidung ein Blatt von unten, das der Knopf in der Fußleiste öffnet.
  const [deciding, setDeciding] = useState(false);
  const decide = useRef<HTMLButtonElement>(null);
  const sheet = useRef<HTMLElement>(null);
  useFocusOnMount(true, heading);
  useFocusReturn(deciding, decide);
  useEffect(() => {
    if (deciding) sheet.current?.focus();
  }, [deciding]);

  const all = detail.candidates;
  const counts = countMarks(all);
  const { favorites, shown } = compared(all, parseFinaleNumbers(search.c));
  const shownNumbers = shown.map((candidate) => candidate.number);
  const bestCandidate = shown.find((candidate) => candidate.number === best);
  const agent = detail.creator?.name ?? t("sets.outcome.agent");
  const locked = improve.state?.promoted !== undefined;
  const points = bestCandidate ? pointsOf(store.drafts, bestCandidate.number) : [];
  const kind = bestCandidate ? pointKind(set, bestCandidate) : "other";
  const anyImage = shown.some((candidate) => viewableImage(candidate));
  const anyModel = shown.some((candidate) => !viewableImage(candidate) && isModel(set, candidate));

  const back = () =>
    void router.navigate({
      to: "/p/$project/sets/$set",
      params: { project: set.projectSlug, set: set.slug },
      search: { c: undefined, mark: undefined, size: undefined },
    });

  function choose(number: number) {
    if (locked || !mayWrite) return;
    setBest(number);
    // Ein Ort ohne Text gehört dem Kandidaten, an dem er gesetzt wurde.
    store.dispatch({ type: "place", candidate: number, anchor: null });
    setAnnouncement(t("finale.announce.best", { number }));
  }

  useShortcuts([
    // Ist das Blatt offen, schließt Esc es; erst danach führt es zurück ins Raster.
    {
      key: "Escape",
      description: "finale.shortcuts.back",
      handler: deciding ? () => setDeciding(false) : back,
    },
    ...(mayWrite && bestCandidate && (kind === "image" || kind === "model") && !locked
      ? [
          {
            key: "p",
            description: "finale.shortcuts.point",
            handler: () => toolRef.current?.toggle(true),
          },
        ]
      : []),
  ]);

  const sharedView = coupled ? { value: shared, onChange: setShared } : undefined;
  const modelView = { link: coupled ? link : undefined, turntable, wireframe, lighting };

  return (
    <>
      <div className="min-w-0 flex-1 lg:overflow-y-auto">
        <div className="grid content-start gap-4 p-4 md:px-6 md:pt-5 md:pb-6">
          <header className="grid min-w-0 gap-2.5">
            <Link
              to="/p/$project/sets/$set"
              params={{ project: set.projectSlug, set: set.slug }}
              search={{ c: undefined, mark: undefined, size: undefined }}
              className="inline-flex w-fit items-center gap-0.5 text-muted-foreground text-sm hover:underline max-lg:min-h-11"
            >
              <ChevronLeftIcon className="size-4" aria-hidden />
              {t("finale.back", { name: set.name })}
            </Link>
            <div className="flex flex-wrap items-center gap-x-2.5 gap-y-2">
              {/* `tabIndex={-1}`: fokussierbar per Programm (beim Öffnen), nicht in der Tab-Reihenfolge; ohne Rahmen. */}
              <h1
                ref={heading}
                tabIndex={-1}
                className="font-bold text-[28px] leading-tight tracking-tight outline-none"
              >
                {t("finale.title")}
              </h1>
              <Badge>{set.name}</Badge>
              <Badge className="bg-status-review text-status-review-fg">
                {t("finale.favorites", { count: favorites.length })}
              </Badge>
              <p className="text-muted-foreground text-[13px]">
                {t("finale.agentLine", { name: agent, count: counts.total })}
              </p>
            </div>
            <SetSteps
              set={set}
              current="finale"
              counts={counts}
              favorites={favorites}
              decided={detail.outcome !== null || counts.promoted > 0}
            />
            <OriginTrail set={set} direct={detail.derivedFrom} />
            <RoleNotice project={set.projectSlug} />
          </header>
          <p role="status" data-slot="announcement" className="sr-only">
            {announcement}
          </p>

          {favorites.length > MAX_COMPARED && (
            <fieldset className="flex flex-wrap items-center gap-x-4 gap-y-1.5 rounded-xl border p-3 text-sm">
              <legend className="px-1 font-medium">{t("finale.pick.legend")}</legend>
              {favorites.map((favorite) => {
                const on = shownNumbers.includes(favorite.number);
                return (
                  <label
                    key={favorite.id}
                    className="inline-flex min-h-8 items-center gap-1.5 max-lg:min-h-11"
                  >
                    <input
                      type="checkbox"
                      className="size-4 accent-signal"
                      checked={on}
                      disabled={on ? shown.length <= MIN_COMPARED : shown.length >= MAX_COMPARED}
                      onChange={() =>
                        onSearchChange(
                          { c: toggleCompared(shownNumbers, favorite.number).join(",") },
                          { replace: true },
                        )
                      }
                    />
                    <span className="mono">#{favorite.number}</span>
                  </label>
                );
              })}
            </fieldset>
          )}

          {shown.length === 0 ? (
            <EmptyState title={t("finale.empty.title")} hint={t("finale.empty.hint")}>
              <Button asChild variant="outline">
                <Link
                  to="/p/$project/sets/$set"
                  params={{ project: set.projectSlug, set: set.slug }}
                  search={{ c: undefined, mark: undefined, size: undefined }}
                >
                  {t("finale.empty.back")}
                </Link>
              </Button>
            </EmptyState>
          ) : (
            <>
              <CardRow numbers={shownNumbers}>
                {shown.map((candidate) => (
                  <FinaleCard
                    key={candidate.id}
                    set={set}
                    candidate={candidate}
                    isBest={candidate.number === best}
                    store={store}
                    shared={sharedView}
                    model={modelView}
                    toolRef={candidate.number === best ? toolRef : undefined}
                    onBest={mayWrite ? () => choose(candidate.number) : undefined}
                  />
                ))}
              </CardRow>
              {(anyImage || anyModel) && (
                <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-[13.5px]">
                  <label className="inline-flex min-h-8 items-center gap-2 max-lg:min-h-11">
                    <input
                      type="checkbox"
                      className="size-4 accent-signal"
                      checked={coupled}
                      onChange={(event) => {
                        // Gekoppelt beginnt alles eingepasst: Die Karten haben vorher jede für sich gezoomt und gedreht.
                        setShared(undefined);
                        setLink(createCameraLink());
                        setCoupled(event.target.checked);
                      }}
                    />
                    {t("finale.view.couple")}
                  </label>
                  {anyImage && (
                    <div className="flex items-center gap-1">
                      <ToolButton
                        label={t("viewer.image.zoomOut")}
                        atLimit={!coupled || !shared}
                        onClick={() => setShared(zoomShared(shared, 1 / ZOOM_STEP))}
                      >
                        <MinusIcon />
                      </ToolButton>
                      <ToolButton
                        label={t("viewer.image.zoomIn")}
                        atLimit={!coupled}
                        onClick={() => setShared(zoomShared(shared, ZOOM_STEP))}
                      >
                        <PlusIcon />
                      </ToolButton>
                      <ToolButton
                        label={t("viewer.image.fit")}
                        pressed={coupled && !shared}
                        atLimit={!coupled}
                        onClick={() => setShared(undefined)}
                      >
                        <MaximizeIcon />
                      </ToolButton>
                    </div>
                  )}
                  {anyModel && (
                    <fieldset className="m-0 flex flex-wrap items-center gap-x-4 gap-y-2 border-0 p-0">
                      <legend className="sr-only">{t("finale.view.model")}</legend>
                      <div className="flex items-center gap-1">
                        <ToolButton
                          label={t("viewer.model.reset")}
                          hint="0"
                          atLimit={!coupled}
                          onClick={() => link.reset()}
                        >
                          <RotateCcwIcon />
                        </ToolButton>
                        <ToolButton
                          label={t("viewer.model.turntable")}
                          pressed={turntable}
                          onClick={() => setTurntable((on) => !on)}
                        >
                          <Rotate3dIcon />
                        </ToolButton>
                        <ToolButton
                          label={t("viewer.model.wireframe")}
                          pressed={wireframe}
                          onClick={() => setWireframe((on) => !on)}
                        >
                          <Grid3x3Icon />
                        </ToolButton>
                      </div>
                      <fieldset className="m-0 flex items-center gap-1 border-0 p-0">
                        <legend className="sr-only">{t("viewer.model.lighting")}</legend>
                        {LIGHT_PRESETS.map((preset) => (
                          <ToolButton
                            key={preset}
                            size="sm"
                            label={t(`viewer.model.light.${preset}`)}
                            pressed={lighting === preset}
                            onClick={() => setLighting(preset)}
                          >
                            {t(`viewer.model.light.${preset}`)}
                          </ToolButton>
                        ))}
                      </fieldset>
                    </fieldset>
                  )}
                </div>
              )}
              {!mayWrite ? null : bestCandidate ? (
                <FinalePoints
                  set={set}
                  best={bestCandidate}
                  store={store}
                  kind={kind}
                  toolRef={toolRef}
                  locked={locked}
                  statuses={improve.state?.points}
                  onAnnounce={setAnnouncement}
                />
              ) : (
                <p className="rounded-xl border border-dashed p-4 text-center text-muted-foreground text-sm">
                  {t("finale.points.chooseBest")}
                </p>
              )}
            </>
          )}
        </div>
      </div>
      {shown.length > 0 && mayWrite && (
        <>
          {/* Am Handy: Der Knopf in der Fußleiste öffnet die Entscheidung als Blatt von unten; ab `lg` steht sie rechts. */}
          <div className="sticky bottom-0 z-10 border-t bg-card px-4 pt-2.5 pb-[max(0.875rem,env(safe-area-inset-bottom))] lg:hidden">
            <Button
              ref={decide}
              type="button"
              className="h-14 w-full text-[15px]"
              aria-expanded={deciding}
              onClick={() => setDeciding(true)}
            >
              {t("finale.decision.open")}
              <ChevronUpIcon aria-hidden />
            </Button>
          </div>
          {deciding && (
            <button
              type="button"
              tabIndex={-1}
              aria-hidden
              className="fixed inset-0 z-40 cursor-default bg-black/40 lg:hidden"
              onClick={() => setDeciding(false)}
            />
          )}
          <aside
            ref={sheet}
            tabIndex={-1}
            aria-label={t("finale.decision.title")}
            className={cn(
              "relative flex flex-col border-t bg-card outline-none lg:min-h-0 lg:w-[380px] lg:shrink-0 lg:border-t-0 lg:border-l",
              "max-lg:fixed max-lg:inset-x-0 max-lg:bottom-0 max-lg:z-50 max-lg:max-h-[88dvh] max-lg:overflow-y-auto max-lg:rounded-t-xl max-lg:pr-[env(safe-area-inset-right)] max-lg:pl-[env(safe-area-inset-left)] max-lg:shadow-2xl",
              !deciding && "max-lg:hidden",
            )}
          >
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="absolute top-1.5 right-1.5 z-10 lg:hidden"
              aria-label={t("finale.decision.close")}
              onClick={() => setDeciding(false)}
            >
              <XIcon />
            </Button>
            <DecisionPanel
              set={set}
              agent={agent}
              best={bestCandidate}
              points={points}
              favorites={favorites}
              openCount={openCandidates(all).length}
              improve={improve}
            />
          </aside>
        </>
      )}
    </>
  );
}

/**
 * Das Finale eines Sets (F-26, ADR 0012): die Favoriten (zwei bis vier, `search.c`) nebeneinander, bei Bildern mit
 * gekoppeltem Zoom und Ausschnitt; der Beste trägt die Punkte, und rechts steht die Entscheidung. Die Ansicht füllt die
 * Fläche und scrollt selbst (links die Karten, rechts die Entscheidung, auf dem Handy untereinander). `Esc` führt zurück
 * ins Raster, `P` setzt einen Punkt am Besten, `1` bis `4` wählen den Weg, `⌘↵` bestätigt ihn.
 */
export function FinalePage({
  set,
  search,
  onSearchChange,
}: {
  set: Asset;
  search: FinaleSearch;
  onSearchChange: (search: FinaleSearch, options?: { replace?: boolean }) => void;
}) {
  const detail = useQuery(candidateSetQuery(set.id));
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto lg:flex-row lg:overflow-hidden">
      {detail.isPending ? (
        <LoadingState rows={3} className="m-6 flex-1 content-start" rowClassName="h-48" />
      ) : hardError(detail) ? (
        <div className="m-6 flex-1">
          <ErrorState error={detail.error} onRetry={() => detail.refetch()} />
        </div>
      ) : (
        <FinaleView
          set={set}
          detail={detail.data}
          search={search}
          onSearchChange={onSearchChange}
        />
      )}
    </div>
  );
}
