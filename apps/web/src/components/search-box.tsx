import { useNavigate, useSearch } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { changeAssetSearch } from "@/lib/asset-search";

/** Suchfeld im Kopf: Enter zeigt die Treffer über alle Projekte unter `/search?q=…`. */
export function SearchBox() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  // Auf der Suchseite zeigt das Feld deren Suchbegriff, auch nach Zurück und Vor.
  const current = useSearch({ from: "/_app/search", shouldThrow: false })?.q ?? "";
  const [value, setValue] = useState(current);
  useEffect(() => setValue(current), [current]);

  return (
    // biome-ignore lint/a11y/useSemanticElements: <search> kennt nicht jeder Browser (und jsdom nicht)
    <form
      role="search"
      aria-label={t("search.label")}
      className="flex min-w-0 flex-1 md:max-w-sm"
      onSubmit={(e) => {
        e.preventDefault();
        void navigate({ to: "/search", search: changeAssetSearch({}, { q: value }) });
      }}
    >
      <input
        type="search"
        value={value}
        onChange={(e) => setValue(e.target.value)}
        placeholder={t("search.placeholder")}
        aria-label={t("search.placeholder")}
        enterKeyHint="search"
        autoComplete="off"
        className="h-8 w-full min-w-0 rounded-lg border bg-background px-3 text-sm"
      />
    </form>
  );
}
