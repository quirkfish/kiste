// Woher die Viewer Dateien und Renditions holen (`AssetSource`). Wie `usePins` und `useModelShare` ein Kontext: Die Viewer
// lesen ihn, ohne dass `Viewer` und die lazy geladenen Chunks die Quelle durchreichen. Ohne Provider gilt die Session-API.
import { createContext, use } from "react";
import { type AssetSource, sessionSource } from "@/lib/asset-source";

const Source = createContext<AssetSource | null>(null);

/** Setzt die Quelle für alle Viewer darunter (die Gastseite); `asset.id` und `version.id` werden dann nicht gelesen. */
export const AssetSourceProvider = Source.Provider;

/**
 * Die Quelle der angezeigten Version: die des Providers, sonst die Session-Quelle aus `asset.id` und `version.number`.
 * Fehlt ohne Provider die `asset.id`, wirft die Session-Quelle (ein Programmierfehler).
 */
export function useAssetSource(asset: { id?: string }, version: { number: number }): AssetSource {
  return use(Source) ?? sessionSource(asset.id, version.number);
}
