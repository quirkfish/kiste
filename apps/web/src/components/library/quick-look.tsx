import type { SearchHit, Version } from "@quirkfish/kiste-api";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { DownloadIcon, XIcon } from "lucide-react";
import { lazy, type ReactNode, Suspense, useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { versionQuery } from "@/api";
import { CreatorMark, SetBadge, StatusBadge } from "@/components/asset-badges";
import { Thumbnail } from "@/components/asset-card";
import { StageSkeleton } from "@/components/asset-detail/viewer-ui";
import FileInfoViewer from "@/components/asset-detail/viewers/file-info-viewer";
import { CopyButton } from "@/components/copy-button";
import { SetPick } from "@/components/sets/set-pick";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Stage } from "@/components/ui/stage";
import { sessionSource } from "@/lib/asset-source";
import { isAudio } from "@/lib/audio";
import { fileTextQuery, looksBinary } from "@/lib/file-text";
import { isModel } from "@/lib/model-source";
import { isText } from "@/lib/text-source";
import { autoFacts, mainFile, promptOf, viewableImage } from "@/lib/version-info";

// three.js sits behind this import: it only loads when someone opens a model's preview.
const ModelViewer = lazy(() => import("@/components/asset-detail/viewers/model-viewer"));
// The detail page's player, as its own chunk like there.
const AudioViewer = lazy(() => import("@/components/asset-detail/viewers/audio-viewer"));

/** How many lines of a text the preview shows. */
const TEXT_LINES = 12;

/** The detail values in the order the preview shows them (keys of the extracted values). */
const FACTS = ["format", "dimensions", "boundingBox", "triangles", "size"] as const;

/** The start of a text file; anything that turns out to be binary falls back to the file info. */
function TextPreview({ hit, version }: { hit: SearchHit; version: Version }) {
  const { t } = useTranslation();
  const file = mainFile(version);
  const text = useQuery({
    ...fileTextQuery(
      sessionSource(hit.id, version.number),
      file ?? { path: "", sha256: "", role: "main", size: 0, mime: "" },
    ),
    enabled: Boolean(file),
  });
  if (!file || text.isError) return <FileInfoViewer asset={hit} version={version} />;
  if (!text.data) return <Skeleton className="h-32" />;
  if (looksBinary(text.data.text)) return <FileInfoViewer asset={hit} version={version} />;
  const lines = text.data.text.split("\n");
  const more = text.data.truncated || lines.length > TEXT_LINES;
  return (
    <div className="grid gap-1">
      <pre className="mono max-h-56 overflow-hidden whitespace-pre-wrap break-words rounded-lg border bg-secondary/40 p-3 text-xs">
        {lines.slice(0, TEXT_LINES).join("\n") || t("library.quickLook.textEmpty")}
      </pre>
      {more && <p className="text-muted-foreground text-xs">{t("library.quickLook.textMore")}</p>}
    </div>
  );
}

/** The kinds whose preview sits on the stage. */
const ON_STAGE: ReadonlySet<SearchHit["type"]> = new Set(["image", "model", "audio"]);

/**
 * The preview per kind: image, 3D and audio on the stage (ADR 0029, section 5; 3D and audio bring it along as viewers),
 * text (first lines) and file info as a reading surface in the shell. Until the version has loaded, the thumbnail sits
 * where the preview will be: on the stage for image, 3D and audio, otherwise framed in the shell (no dark flash before
 * a light reading surface).
 */
function Preview({ hit, version }: { hit: SearchHit; version: Version | undefined }) {
  if (!version) {
    const thumbnail = <Thumbnail sha256={hit.thumbnailSha256} type={hit.type} />;
    return ON_STAGE.has(hit.type) ? (
      <Stage data-quick-look-stage>{thumbnail}</Stage>
    ) : (
      <div className="overflow-hidden rounded-lg border">{thumbnail}</div>
    );
  }
  const image = viewableImage(version);
  if (image) {
    return (
      <Stage data-quick-look-stage className="grid h-72 place-items-center p-3">
        <img
          src={sessionSource(hit.id, version.number).fileUrl(image.path)}
          alt={hit.name}
          className="max-h-full max-w-full object-contain"
        />
      </Stage>
    );
  }
  if (isModel(hit, version)) {
    return (
      <Suspense fallback={<StageSkeleton size="h-64" />}>
        <ModelViewer asset={hit} version={version} compact />
      </Suspense>
    );
  }
  if (isText(hit, version)) return <TextPreview hit={hit} version={version} />;
  if (isAudio(hit, version)) {
    return (
      <Suspense fallback={<StageSkeleton size="h-40" />}>
        <AudioViewer asset={hit} version={version} />
      </Suspense>
    );
  }
  return <FileInfoViewer asset={hit} version={version} />;
}

/** One row of the details. */
function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <>
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="m-0 min-w-0 break-words">{children}</dd>
    </>
  );
}

/**
 * The preview ("Quick Look", Space) of the hit at the cursor: image, 3D, text or file info, with details below (format,
 * dimensions, provenance, prompt), the reference `project/asset` to copy, "Open" and "Download". On desktop it sits to
 * the right of the list and follows the cursor; on phones it is a bottom sheet. If focus comes here on open
 * (`focusOnOpen`, via the button), it lands on the heading; `onClose(true)` says it should return to the button.
 */
export function QuickLook({
  hit,
  focusOnOpen,
  onClose,
}: {
  hit: SearchHit;
  focusOnOpen: boolean;
  onClose: (restoreFocus: boolean) => void;
}) {
  const { t, i18n } = useTranslation();
  const heading = useRef<HTMLHeadingElement>(null);
  const panel = useRef<HTMLElement>(null);
  const isSet = hit.kind === "candidate_set";
  const locale = i18n.resolvedLanguage;
  const version = useQuery({
    ...versionQuery(hit.id, hit.currentVersion ?? 0),
    enabled: !isSet && hit.currentVersion !== null,
  });
  // Only on open: when the cursor moves, focus stays where it is.
  // biome-ignore lint/correctness/useExhaustiveDependencies: once on mount
  useEffect(() => {
    if (focusOnOpen) heading.current?.focus();
  }, []);

  const data = version.data;
  const file = data && mainFile(data);
  const facts = new Map(data ? autoFacts(data, locale).map((fact) => [fact.key, fact.value]) : []);
  const origin = [facts.get("tool"), facts.get("model")].filter(Boolean).join(" · ");
  const prompt = data && promptOf(data).prompt;
  const open = isSet
    ? { to: "/p/$project/sets/$set" as const, params: { project: hit.projectSlug, set: hit.slug } }
    : {
        to: "/p/$project/a/$asset" as const,
        params: { project: hit.projectSlug, asset: hit.slug },
      };

  return (
    <>
      {/* The sheet on phones: a tap outside closes it. On desktop the preview sits next to the list. */}
      <button
        type="button"
        tabIndex={-1}
        aria-hidden
        className="fixed inset-0 z-20 cursor-default bg-black/40 lg:hidden"
        onClick={() => onClose(false)}
      />
      <aside
        ref={panel}
        data-quick-look
        aria-label={t("library.quickLook.label")}
        className="fixed inset-x-0 bottom-0 z-30 flex max-h-[85dvh] flex-col overflow-hidden rounded-t-xl border bg-card shadow-2xl lg:sticky lg:top-0 lg:z-auto lg:max-h-[calc(100dvh-6rem)] lg:self-start lg:rounded-xl lg:shadow-none max-lg:pr-[env(safe-area-inset-right)] max-lg:pl-[env(safe-area-inset-left)]"
      >
        <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-auto p-4">
          <div className="flex items-center gap-2">
            <span className="font-semibold text-muted-foreground text-xs uppercase tracking-wide">
              {t("library.quickLook.label")}
            </span>
            {/* The key that opens and closes the preview (see the overview with `?`). */}
            <kbd aria-hidden className="mono rounded border bg-secondary px-1.5 py-0.5 text-xs">
              ␣
            </kbd>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="ml-auto"
              aria-label={t("library.quickLook.close")}
              onClick={() => onClose(Boolean(panel.current?.contains(document.activeElement)))}
            >
              <XIcon />
            </Button>
          </div>
          <div className="grid gap-2">
            <h2
              ref={heading}
              tabIndex={-1}
              className="break-words font-bold text-xl tracking-tight outline-none"
            >
              {hit.name}
            </h2>
            <div className="flex flex-wrap items-center gap-1.5">
              {isSet ? (
                <>
                  <SetBadge />
                  <Badge>
                    {t("library.quickLook.setCount", { count: hit.currentVersion ?? 0 })}
                  </Badge>
                </>
              ) : (
                <>
                  <Badge>{t(`assets.type.${hit.type}`)}</Badge>
                  {hit.status && <StatusBadge status={hit.status} />}
                  {hit.currentVersion !== null && (
                    <Badge className="mono">
                      {t("library.quickLook.version", { number: hit.currentVersion })}
                    </Badge>
                  )}
                </>
              )}
            </div>
          </div>

          {!isSet && hit.currentVersion === null ? (
            <p className="text-muted-foreground text-sm">{t("library.quickLook.noVersion")}</p>
          ) : (
            // With `key`: when the cursor moves the preview starts fresh (viewer, text excerpt); the panel stays.
            <Preview key={hit.id} hit={hit} version={data} />
          )}
          {version.isError && (
            <p role="alert" className="text-destructive text-sm">
              {t("library.quickLook.loadFailed")}
            </p>
          )}

          <section className="grid gap-2">
            <h3 className="font-semibold text-muted-foreground text-xs uppercase tracking-wide">
              {t("library.quickLook.details")}
            </h3>
            <dl className="m-0 grid grid-cols-[6rem_minmax(0,1fr)] gap-x-3 gap-y-1.5 text-sm">
              {FACTS.map(
                (key) =>
                  facts.has(key) && (
                    <Row key={key} label={t(`assetDetail.metadata.fact.${key}`)}>
                      {facts.get(key)}
                    </Row>
                  ),
              )}
              {origin && <Row label={t("assetDetail.metadata.provenance")}>{origin}</Row>}
              {hit.creator && (
                <Row label={t("library.quickLook.creator")}>
                  <CreatorMark user={hit.creator} />
                </Row>
              )}
              {prompt && (
                <Row label={t("library.quickLook.prompt")}>
                  <span className="mono line-clamp-4 text-xs">{prompt}</span>
                </Row>
              )}
            </dl>
            {/* The number of candidates is already shown as a badge above; here the pick (ADR 0020). */}
            {isSet && <SetPick pick={hit.pick} decision={hit.decision} />}
          </section>

          <div className="mono flex items-center gap-2 rounded-lg bg-secondary px-3 py-2 text-xs">
            <span className="min-w-0 flex-1 truncate" title={hit.ref}>
              {hit.ref}
            </span>
            <CopyButton text={hit.ref} label={t("library.quickLook.copyReference")} />
          </div>
        </div>
        <div className="flex gap-2 border-t p-4 max-lg:pb-[max(1rem,env(safe-area-inset-bottom))]">
          <Button asChild className="flex-1">
            <Link {...open}>
              {t(isSet ? "library.quickLook.openSet" : "library.quickLook.open")}
            </Link>
          </Button>
          {file && data && (
            <Button asChild variant="outline">
              <a
                href={sessionSource(hit.id, data.number).fileUrl(file.path)}
                download
                aria-label={t("library.quickLook.download")}
              >
                <DownloadIcon />
              </a>
            </Button>
          )}
        </div>
      </aside>
    </>
  );
}
