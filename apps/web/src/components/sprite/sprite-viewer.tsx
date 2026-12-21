import { useMutation } from "@tanstack/react-query";
import { FilmIcon, Grid2x2Icon, PencilIcon } from "lucide-react";
import { type ReactNode, useId, useState } from "react";
import { useTranslation } from "react-i18next";
import type { ViewerAsset, ViewerVersion } from "@/components/asset-detail/viewer";
import { ToolButton } from "@/components/asset-detail/viewer-ui";
import { FormError } from "@/components/form";
import { useSpriteEdit } from "@/components/sprite/sprite-edit";
import { SpritePlayer } from "@/components/sprite/sprite-player";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { stageName } from "@/lib/candidates";
import {
  FIELD_LIMITS,
  type SheetFields,
  type SpriteSheet,
  sheetFields,
  sheetFromFields,
  spriteSheetOf,
} from "@/lib/sprite-sheet";

type Mode = "flipbook" | "sheet" | "edit";

/** A number field of the form; optional fields left empty show their default as placeholder. */
function NumberField({
  label,
  value,
  placeholder,
  min,
  max,
  onChange,
}: {
  label: string;
  value: string;
  placeholder?: string;
  min: number;
  max?: number;
  onChange: (value: string) => void;
}) {
  const id = useId();
  return (
    <div className="grid gap-1">
      <label htmlFor={id} className="text-sm">
        {label}
      </label>
      <Input
        id={id}
        type="number"
        inputMode="numeric"
        min={min}
        max={max}
        step={1}
        value={value}
        placeholder={placeholder}
        onChange={(event) => onChange(event.target.value)}
        className="w-24 tabular-nums"
      />
    </div>
  );
}

/**
 * "Play as sprite sheet": enter columns, rows, frames and frame rate; the preview runs live above the form (`onDraft`).
 * Saving writes `metadata.spritesheet` of the version or candidate (editor role), in a candidate set optionally for all
 * candidates. Without permission to save, the grid can only be tried out.
 */
function SheetForm({
  fields,
  saved,
  onFields,
  onDone,
  onCancel,
}: {
  fields: SheetFields;
  /** The saved grid, if any (then it can be removed). */
  saved: boolean;
  onFields: (fields: SheetFields) => void;
  /** After saving: the saved grid (`null`: removed) and the message for it. */
  onDone: (sheet: SpriteSheet | null, message: string) => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation();
  const editing = useSpriteEdit();
  const sheet = sheetFromFields(fields);
  const save = useMutation({
    mutationFn: async ({ value, all }: { value: SpriteSheet | null; all: boolean }) => {
      if (all && value && editing?.saveAll) await editing.saveAll(value);
      else await editing?.save(value);
      return { value, all };
    },
    onSuccess: ({ value, all }) =>
      onDone(
        value,
        value === null
          ? t("viewer.sprite.form.removed")
          : all
            ? t("viewer.sprite.form.savedAll", { count: editing?.count ?? 0 })
            : t("viewer.sprite.form.saved"),
      ),
  });
  const set = (key: keyof SheetFields) => (value: string) => onFields({ ...fields, [key]: value });
  const columns = Number(fields.columns) || 0;
  const rows = Number(fields.rows) || 0;
  const mayEdit = !!editing?.canSave;

  return (
    <form
      aria-label={t("viewer.sprite.form.title")}
      className="grid gap-3 rounded-lg border p-3"
      onSubmit={(event) => {
        event.preventDefault();
        if (sheet && mayEdit) save.mutate({ value: sheet, all: false });
      }}
    >
      <p className="text-muted-foreground text-sm">{t("viewer.sprite.form.hint")}</p>
      <div className="flex flex-wrap gap-3">
        <NumberField
          label={t("viewer.sprite.form.columns")}
          value={fields.columns}
          {...FIELD_LIMITS.columns}
          onChange={set("columns")}
        />
        <NumberField
          label={t("viewer.sprite.form.rows")}
          value={fields.rows}
          {...FIELD_LIMITS.rows}
          onChange={set("rows")}
        />
        <NumberField
          label={t("viewer.sprite.form.frames")}
          value={fields.frames}
          min={1}
          max={columns * rows || undefined}
          placeholder={columns * rows ? String(columns * rows) : undefined}
          onChange={set("frames")}
        />
        <NumberField
          label={t("viewer.sprite.form.fps")}
          value={fields.fps}
          {...FIELD_LIMITS.fps}
          onChange={set("fps")}
        />
      </div>
      {!sheet && (fields.columns !== "" || fields.rows !== "") && (
        <p className="text-muted-foreground text-sm">{t("viewer.sprite.form.invalid")}</p>
      )}
      {!mayEdit && (
        <p className="text-muted-foreground text-sm">{t("viewer.sprite.form.tryOnly")}</p>
      )}
      <FormError error={save.error} />
      <div className="flex flex-wrap gap-2">
        {mayEdit && (
          <Button type="submit" disabled={!sheet || save.isPending}>
            {t("viewer.sprite.form.save")}
          </Button>
        )}
        {mayEdit && editing?.saveAll && (
          <Button
            type="button"
            variant="outline"
            disabled={!sheet || save.isPending}
            onClick={() => sheet && save.mutate({ value: sheet, all: true })}
          >
            {t("viewer.sprite.form.saveAll", { count: editing.count ?? 0 })}
          </Button>
        )}
        {mayEdit && saved && (
          <Button
            type="button"
            variant="outline"
            disabled={save.isPending}
            onClick={() => save.mutate({ value: null, all: false })}
          >
            {t("viewer.sprite.form.remove")}
          </Button>
        )}
        <Button type="button" variant="ghost" onClick={onCancel} disabled={save.isPending}>
          {t("common.cancel")}
        </Button>
      </div>
      {save.isPending && (
        <p role="status" className="text-muted-foreground text-sm">
          {t("viewer.sprite.form.saving")}
        </p>
      )}
    </form>
  );
}

/**
 * Image version with sprite sheet support: if it has a valid `metadata.spritesheet`, it shows the flipbook; "Whole
 * sheet" switches to the normal image (with zoom and points) and back. Without a grid the image is shown and, where the
 * viewer may edit (`SpriteEditProvider`), "Play as sprite sheet". A just-saved grid applies immediately, even before the
 * version has reloaded.
 */
export function SpriteViewer({
  asset,
  version,
  src,
  image,
}: {
  asset: ViewerAsset;
  version: ViewerVersion;
  /** URL of the main file (original). */
  src: string;
  /** The normal image (image viewer). */
  image: ReactNode;
}) {
  const { t } = useTranslation();
  const editing = useSpriteEdit();
  // `undefined`: nothing saved, the version's grid applies; `null`: just removed.
  const [saved, setSaved] = useState<SpriteSheet | null | undefined>(undefined);
  const stored = saved === undefined ? version.metadata.spritesheet : saved;
  const sheet = spriteSheetOf({ spritesheet: stored });
  const [mode, setMode] = useState<Mode>(sheet ? "flipbook" : "sheet");
  const [fields, setFields] = useState<SheetFields>(() => sheetFields());
  // Result of the last save ("Grid saved."); shown below the viewer until editing resumes.
  const [notice, setNotice] = useState("");
  const draft = sheetFromFields(fields);
  const preview = mode === "edit" ? spriteSheetOf({ spritesheet: draft }) : sheet;

  function edit() {
    setFields(sheetFields(sheet && (stored as SpriteSheet)));
    setNotice("");
    setMode("edit");
  }
  const editButton = editing && (
    <ToolButton label={t("viewer.sprite.edit")} onClick={edit}>
      <PencilIcon />
    </ToolButton>
  );

  let body: ReactNode;
  if (mode === "flipbook" && sheet) {
    body = (
      <SpritePlayer
        src={src}
        sheet={sheet}
        alt={stageName(t, asset, version)}
        toolbar={
          <>
            <ToolButton
              label={t("viewer.sprite.wholeSheet")}
              pressed={false}
              onClick={() => setMode("sheet")}
            >
              <Grid2x2Icon />
            </ToolButton>
            {editButton}
          </>
        }
      />
    );
  } else if (mode === "edit") {
    body = (
      <div className="grid gap-3">
        {preview ? (
          <SpritePlayer src={src} sheet={preview} alt={stageName(t, asset, version)} />
        ) : (
          image
        )}
        <SheetForm
          fields={fields}
          saved={!!sheet}
          onFields={setFields}
          onCancel={() => setMode(sheet ? "flipbook" : "sheet")}
          onDone={(value, message) => {
            setSaved(value);
            setNotice(message);
            setMode(value ? "flipbook" : "sheet");
          }}
        />
      </div>
    );
  } else {
    body = (
      <div className="grid gap-2">
        {image}
        {sheet ? (
          <div className="flex flex-wrap items-center gap-2">
            <ToolButton
              label={t("viewer.sprite.wholeSheet")}
              pressed
              onClick={() => setMode("flipbook")}
            >
              <Grid2x2Icon />
            </ToolButton>
            {editButton}
          </div>
        ) : (
          editing && (
            <div>
              <Button type="button" variant="outline" size="sm" onClick={edit}>
                <FilmIcon />
                {t("viewer.sprite.playAsSheet")}
              </Button>
            </div>
          )
        )}
      </div>
    );
  }
  return (
    <div className="grid gap-2">
      {body}
      <p role="status" className="text-muted-foreground text-sm empty:hidden">
        {notice}
      </p>
    </div>
  );
}
