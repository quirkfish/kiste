// List or grid in the cast (ADR 0029, section 6): the default is the grid for image, 3D and video, otherwise the list.
// The browser remembers the choice per type filter (`localStorage`); without storage (private window, blocked cookies)
// the default applies and the page still renders.
import type { AssetType } from "@kiste/core";
import { useState } from "react";

export const CAST_LAYOUTS = ["list", "grid"] as const;
export type CastLayout = (typeof CAST_LAYOUTS)[number];

const GRID_TYPES: readonly AssetType[] = ["image", "model", "video"];

/** The default for a type filter: grid for image, 3D and video, otherwise (also without a filter) the list. */
export const defaultCastLayout = (type: AssetType | undefined): CastLayout =>
  type && GRID_TYPES.includes(type) ? "grid" : "list";

/** The key in the browser's storage, per type filter (`all` without one). */
export const castLayoutKey = (type: AssetType | undefined) => `kiste.castLayout.${type ?? "all"}`;

/** The remembered choice for the type filter, otherwise `undefined` (also when the browser refuses storage). */
export function storedCastLayout(type: AssetType | undefined): CastLayout | undefined {
  try {
    const value = globalThis.localStorage?.getItem(castLayoutKey(type));
    return CAST_LAYOUTS.find((layout) => layout === value);
  } catch {
    return undefined;
  }
}

/** Remembers the choice for the type filter; if the browser refuses storage, it only lasts until the next reload. */
export function storeCastLayout(type: AssetType | undefined, layout: CastLayout) {
  try {
    globalThis.localStorage?.setItem(castLayoutKey(type), layout);
  } catch {
    // Without storage the choice stays in the page state.
  }
}

/** List or grid for the type filter: this session's choice, otherwise the remembered one, otherwise the default. */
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
