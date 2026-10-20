import { NAME_MAX_LENGTH } from "@kiste/core";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { promoteTargetsQuery } from "@/api";
import { Field, FormError } from "@/components/form";
import { hardError } from "@/lib/errors";
import { useDebounced } from "@/lib/hooks";
import type { PromoteChoice, PromoteTarget } from "@/lib/promote";

/** Suche nach dem Asset des Projekts, das neue Versionen bekommt: Ergebnisse als Auswahl (nur Assets, keine Sets). */
function TargetPicker({
  project,
  value,
  onChange,
}: {
  project: string;
  value: PromoteTarget | undefined;
  onChange: (target: PromoteTarget) => void;
}) {
  const { t } = useTranslation();
  const [query, setQuery] = useState("");
  const q = useDebounced(query.trim());
  // Beim Tippen bleibt die vorige Liste stehen, bis die neue da ist.
  const targets = useQuery({
    ...promoteTargetsQuery(project, q),
    placeholderData: keepPreviousData,
  });

  return (
    <div className="grid gap-2 pl-6">
      <Field
        label={t("sets.promote.search")}
        type="search"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        autoComplete="off"
        enterKeyHint="search"
      />
      {targets.isPending ? (
        <p role="status" className="text-muted-foreground text-sm">
          {t("common.loading")}
        </p>
      ) : hardError(targets) ? (
        <FormError error={targets.error} />
      ) : targets.data.length === 0 ? (
        <p className="text-muted-foreground text-sm">{t("sets.promote.noAssets")}</p>
      ) : (
        <fieldset className="grid max-h-48 gap-1 overflow-y-auto">
          <legend className="sr-only">{t("sets.promote.results")}</legend>
          {targets.data.map((asset) => (
            <label
              key={asset.id}
              className="flex min-h-8 items-center gap-2 text-sm max-lg:min-h-11"
            >
              <input
                type="radio"
                name="target"
                className="size-4 accent-primary"
                checked={value?.id === asset.id}
                onChange={() =>
                  onChange({
                    id: asset.id,
                    name: asset.name,
                    ref: asset.ref,
                    currentVersion: asset.currentVersion,
                  })
                }
              />
              <span className="min-w-0 break-words">{asset.name}</span>
              <span className="shrink-0 text-muted-foreground text-xs">
                {t(`assets.type.${asset.type}`)}
              </span>
            </label>
          ))}
        </fieldset>
      )}
      {value && (
        <p role="status" className="text-sm">
          {t("sets.promote.selected", { name: value.name })}
        </p>
      )}
    </div>
  );
}

/**
 * Wohin es geht (F-22): ein neues Asset mit Namen oder eine neue Version eines bestehenden Assets im selben Projekt
 * (Suche, nur Assets). Der Dialog im Raster und die Entscheidung im Finale teilen es; die Wahl (`value`) gehört dem
 * Aufrufer, damit sie bleibt, wenn das Formular an anderer Stelle neu entsteht. Beim Erscheinen nimmt das Feld für den
 * Namen den Fokus (`autoFocus`, Standard ja), sein Text ist markiert: Der Vorschlag lässt sich übernehmen oder
 * überschreiben. Wer das Formular beim Blättern durch eine Auswahl aufbaut (Pfeiltasten), schaltet es aus: Der Fokus soll
 * bei der Auswahl bleiben.
 */
export function PromoteForm({
  project,
  value,
  onChange,
  autoFocus = true,
}: {
  project: string;
  value: PromoteChoice;
  onChange: (choice: PromoteChoice) => void;
  autoFocus?: boolean;
}) {
  const { t } = useTranslation();
  const name = useRef<HTMLInputElement>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: nur beim Erscheinen; wer tippt, behält seinen Fokus
  useEffect(() => {
    if (!autoFocus || value.mode !== "new-asset") return;
    name.current?.focus();
    name.current?.select();
  }, []);

  return (
    <fieldset className="grid gap-3">
      <legend className="sr-only">{t("sets.promote.target")}</legend>
      <label className="flex items-center gap-2 text-sm max-lg:min-h-11">
        <input
          type="radio"
          name="mode"
          className="size-4 accent-primary"
          checked={value.mode === "new-asset"}
          onChange={() => onChange({ ...value, mode: "new-asset" })}
        />
        {t("sets.promote.newAsset")}
      </label>
      {value.mode === "new-asset" && (
        <div className="pl-6">
          <Field
            ref={name}
            label={t("sets.promote.name")}
            value={value.name}
            onChange={(e) => onChange({ ...value, name: e.target.value })}
            maxLength={NAME_MAX_LENGTH}
            required
            autoComplete="off"
          />
        </div>
      )}
      <label className="flex items-center gap-2 text-sm max-lg:min-h-11">
        <input
          type="radio"
          name="mode"
          className="size-4 accent-primary"
          checked={value.mode === "new-version"}
          onChange={() => onChange({ ...value, mode: "new-version" })}
        />
        {t("sets.promote.newVersion")}
      </label>
      {value.mode === "new-version" && (
        <TargetPicker
          project={project}
          value={value.target}
          onChange={(target) => onChange({ ...value, target })}
        />
      )}
    </fieldset>
  );
}
