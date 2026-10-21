import { type ComponentProps, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";

/** Schaltfläche, die den Dateiauswahldialog öffnet (auf dem Handy der Weg, Dateien hinzuzufügen). */
export function FilePickerButton({
  onFiles,
  multiple = false,
  ...props
}: { onFiles: (files: File[]) => void; multiple?: boolean } & Omit<
  ComponentProps<typeof Button>,
  "onClick"
>) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <Button type="button" variant="outline" {...props} onClick={() => input.current?.click()} />
      <input
        ref={input}
        type="file"
        multiple={multiple}
        hidden
        onChange={(event) => {
          // Die Liste vor dem Zurücksetzen kopieren; erst das Zurücksetzen lässt dieselbe Datei erneut wählen.
          const files = Array.from(event.target.files ?? []);
          event.target.value = "";
          if (files.length > 0) onFiles(files);
        }}
      />
    </>
  );
}

type Dropped = { files: File[]; folders: number };

/** Dateien eines Drops; Ordner lassen sich nicht hochladen und werden gezählt. Nur während des Drop-Ereignisses lesbar. */
function filesOf(transfer: DataTransfer | null): Dropped {
  const dropped: Dropped = { files: [], folders: 0 };
  for (const item of Array.from(transfer?.items ?? [])) {
    if (item.kind !== "file") continue;
    if (item.webkitGetAsEntry?.()?.isDirectory) {
      dropped.folders++;
      continue;
    }
    const file = item.getAsFile();
    if (file) dropped.files.push(file);
  }
  return dropped;
}

const carriesFiles = (event: DragEvent) => event.dataTransfer?.types.includes("Files") ?? false;

/**
 * Nimmt Dateien an, die irgendwo auf die Seite gezogen werden, und zeigt dabei `label` über der Seite.
 * Mit `single` zählt nur eine einzelne Datei. Dateien, die neben dem Rahmen landen, öffnet der Browser
 * sonst in der Seite und wirft damit die App weg; solange der Rahmen steht, verhindert er das. Mit `readOnly` (die Rolle
 * erlaubt kein Hochladen) bleibt genau das: keine Überlagerung, kein `onFiles`, ein Drop zeigt nur den Hinweis dazu.
 */
export function FileDropZone({
  onFiles,
  label,
  single = false,
  readOnly = false,
}: {
  onFiles: (files: File[]) => void;
  label: string;
  single?: boolean;
  readOnly?: boolean;
}) {
  const { t } = useTranslation();
  const [dragging, setDragging] = useState(false);
  const [notice, setNotice] = useState<"folders" | "single" | "readOnly">();
  const latest = useRef(onFiles);
  latest.current = onFiles;

  useEffect(() => {
    // Alle Elemente, über denen die Datei gerade schwebt; dragenter/dragleave kommen für jedes verschachtelte Element.
    const targets = new Set<EventTarget>();
    const update = () => {
      for (const target of targets)
        if (target instanceof Node && !target.isConnected) targets.delete(target);
      setDragging(!readOnly && targets.size > 0);
    };
    const enter = (event: DragEvent) => {
      if (!carriesFiles(event) || !event.target) return;
      targets.add(event.target);
      setNotice(undefined);
      update();
    };
    const over = (event: DragEvent) => {
      if (!carriesFiles(event)) return;
      event.preventDefault(); // erlaubt das Ablegen (auch ohne Recht: Sonst öffnete der Browser die Datei)
      if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
    };
    const leave = (event: DragEvent) => {
      if (!carriesFiles(event) || !event.target) return;
      targets.delete(event.target);
      update();
    };
    const drop = (event: DragEvent) => {
      if (!carriesFiles(event)) return;
      event.preventDefault();
      targets.clear();
      update();
      if (readOnly) return setNotice("readOnly");
      const { files, folders } = filesOf(event.dataTransfer);
      if (single && files.length + folders > 1) return setNotice("single");
      if (folders > 0) setNotice("folders");
      if (files.length > 0) latest.current(files);
    };
    const handlers = { dragenter: enter, dragover: over, dragleave: leave, drop } as const;
    for (const [type, handler] of Object.entries(handlers)) {
      window.addEventListener(type, handler as EventListener);
    }
    return () => {
      for (const [type, handler] of Object.entries(handlers)) {
        window.removeEventListener(type, handler as EventListener);
      }
    };
  }, [single, readOnly]);

  return (
    <>
      {dragging && (
        <div
          aria-hidden
          className="pointer-events-none fixed inset-3 z-40 grid place-items-center rounded-2xl border-2 border-primary border-dashed bg-background/85 p-6 text-center font-medium text-lg"
        >
          {label}
        </div>
      )}
      {notice && (
        <div
          role="alert"
          className="mb-4 flex items-center justify-between gap-2 rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-destructive text-sm"
        >
          {t(`uploads.notice.${notice}`)}
          <Button variant="ghost" size="xs" onClick={() => setNotice(undefined)}>
            {t("uploads.notice.dismiss")}
          </Button>
        </div>
      )}
    </>
  );
}
