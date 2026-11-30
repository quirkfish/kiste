// Liste oder Raster in der Besetzung (ADR 0029, Abschnitt 6): Standard ist das Raster für Bild, 3D und Video, sonst die
// Liste. Die Wahl merkt sich der Browser je Typfilter (`localStorage`); ohne Speicher (privates Fenster, gesperrte
// Cookies) gilt der Standard, und die Seite rendert trotzdem.
import type { AssetType } from "@kiste/core";
import { useState } from "react";

export const CAST_LAYOUTS = ["list", "grid"] as const;
export type CastLayout = (typeof CAST_LAYOUTS)[number];

const GRID_TYPES: readonly AssetType[] = ["image", "model", "video"];

/** Der Standard für einen Typfilter: Raster für Bild, 3D und Video, sonst (auch ohne Filter) die Liste. */
export const defaultCastLayout = (type: AssetType | undefined): CastLayout =>
  type && GRID_TYPES.includes(type) ? "grid" : "list";

/** Der Schlüssel im Speicher des Browsers, je Typfilter (`all` ohne). */
export const castLayoutKey = (type: AssetType | undefined) => `kiste.castLayout.${type ?? "all"}`;

/** Die gemerkte Wahl für den Typfilter, sonst `undefined` (auch, wenn der Browser den Speicher verweigert). */
export function storedCastLayout(type: AssetType | undefined): CastLayout | undefined {
  try {
    const value = globalThis.localStorage?.getItem(castLayoutKey(type));
    return CAST_LAYOUTS.find((layout) => layout === value);
  } catch {
    return undefined;
  }
}

/** Merkt die Wahl für den Typfilter; verweigert der Browser den Speicher, gilt sie nur bis zum Neuladen. */
export function storeCastLayout(type: AssetType | undefined, layout: CastLayout) {
  try {
    globalThis.localStorage?.setItem(castLayoutKey(type), layout);
  } catch {
    // Ohne Speicher bleibt die Wahl im Zustand der Seite.
  }
}

/** Liste oder Raster für den Typfilter: die Wahl dieser Sitzung, sonst die gemerkte, sonst der Standard. */
export function useCastLayout(type: AssetType | undefined) {
  const [chosen, setChosen] = useState<Partial<Record<string, CastLayout>>>({});
  const key = castLayoutKey(type);
  const layout = chosen[key] ?? storedCastLayout(type) ?? defaultCastLayout(type);
  const choose = (next: CastLayout) => {
    setChosen((old) => ({ ...old, [key]: next }));
    storeCastLayout(type, next);
  };
  return [layout, choose] as const;
}
