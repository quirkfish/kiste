import type { SearchHit, Version } from "@kiste/api";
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

// three.js steckt erst hinter diesem Import: Er lädt nur, wenn jemand die Vorschau eines Modells öffnet.
const ModelViewer = lazy(() => import("@/components/asset-detail/viewers/model-viewer"));
// Der Player der Detailseite, als eigener Chunk wie dort.
const AudioViewer = lazy(() => import("@/components/asset-detail/viewers/audio-viewer"));

/** So viele Zeilen eines Textes zeigt die Vorschau. */
const TEXT_LINES = 12;

/** Die Werte der Angaben in der Reihenfolge, in der die Vorschau sie zeigt (Schlüssel der ausgelesenen Werte). */
const FACTS = ["format", "dimensions", "boundingBox", "triangles", "size"] as const;

/** Der Anfang einer Textdatei; was sich als Binärdatei zeigt, fällt auf die Dateiinfo zurück. */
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

/** Die Arten, deren Vorschau auf der Bühne steht. */
const ON_STAGE: ReadonlySet<SearchHit["type"]> = new Set(["image", "model", "audio"]);

/**
 * Die Vorschau je Art: Bild, 3D und Audio auf der Bühne (ADR 0029, Abschnitt 5; 3D und Audio bringen sie als Viewer mit),
 * Text (erste Zeilen) und die Dateiinfo als Lesefläche in der Hülle. Bis die Version da ist, steht das Thumbnail dort, wo
 * die Vorschau gleich steht: bei Bild, 3D und Ton auf der Bühne, sonst gerahmt in der Hülle (kein dunkler Blitz vor einer
 * hellen Lesefläche).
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

/** Eine Zeile der Angaben. */
function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <>
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="m-0 min-w-0 break-words">{children}</dd>
    </>
  );
}

/**
 * Die Vorschau („Quick Look“, Leertaste) des Treffers am Cursor: Bild, 3D, Text oder Dateiinfo, darunter Angaben (Format,
 * Maße, Herkunft, Prompt), die Referenz `projekt/asset` zum Kopieren, „Öffnen“ und „Herunterladen“. Am Rechner steht sie
 * rechts neben der Liste und folgt dem Cursor; auf dem Handy ist sie ein Blatt von unten. Kommt der Fokus beim Öffnen hierher
 * (`focusOnOpen`, per Knopf), liegt er auf der Überschrift; `onClose(true)` sagt, dass er zurück zum Knopf soll.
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
  // Nur beim Öffnen: Wechselt der Cursor, bleibt der Fokus, wo er ist.
  // biome-ignore lint/correctness/useExhaustiveDependencies: einmal beim Erscheinen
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
      {/* Das Blatt auf dem Handy: ein Tipp daneben schließt es. Am Rechner steht die Vorschau neben der Liste. */}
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
            {/* Die Taste, die die Vorschau öffnet und schließt (siehe die Übersicht mit `?`). */}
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
            // Mit `key`: Beim Wechsel des Cursors beginnt die Vorschau neu (Viewer, Textabschnitt); die Tafel bleibt stehen.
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
            {/* Die Zahl der Kandidaten steht schon oben als Marke; hier die Wahl (ADR 0020). */}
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
