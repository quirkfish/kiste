import { type ComponentProps, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";

/** Button that opens the file picker (on phones the way to add files). */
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
          // Copy the list before resetting; only resetting lets the same file be picked again.
          const files = Array.from(event.target.files ?? []);
          event.target.value = "";
          if (files.length > 0) onFiles(files);
        }}
      />
    </>
  );
}

type Dropped = { files: File[]; folders: number };

/** Files of a drop; folders cannot be uploaded and are counted. Readable only during the drop event. */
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
 * Accepts files dragged anywhere onto the page and shows `label` over the page meanwhile. With `single` only a single
 * file counts. Files dropped outside the frame would otherwise be opened by the browser in the page, discarding the
 * app; while the frame is mounted it prevents that. With `readOnly` (the role does not allow uploads) only that remains:
 * no overlay, no `onFiles`, a drop only shows the corresponding hint.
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
    // All elements the file is currently hovering over; dragenter/dragleave fire for every nested element.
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
      event.preventDefault(); // allows dropping (even without permission: otherwise the browser would open the file)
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
