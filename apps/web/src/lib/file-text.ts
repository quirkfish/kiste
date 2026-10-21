// Lädt den Anfang einer Textdatei für den Text-Viewer: höchstens `TEXT_LIMIT` Bytes, auch bei sehr großen Dateien.
import { KisteApiError } from "@kiste/api";
import { queryOptions } from "@tanstack/react-query";
import type { AssetSource, SourceFile } from "@/lib/asset-source";
import { TEXT_LIMIT } from "@/lib/text-source";

export type FileText = {
  text: string;
  /** Die Datei ist größer als das Geladene; es fehlt ihr Ende. */
  truncated: boolean;
};

/**
 * Bytes als UTF-8. Ist die Datei abgeschnitten, fehlt von einem Zeichen, das an der Grenze zerrissen wurde, der
 * Rest: Es soll nicht als „�“ am Ende stehen, sondern gar nicht.
 */
export const decodeText = (bytes: Uint8Array, truncated: boolean) =>
  new TextDecoder("utf-8").decode(bytes, { stream: truncated });

/** Sieht der Text nach einer Binärdatei aus? Ein NUL-Byte steht in keinem Text (auch UTF-16 enthält welche). */
export const looksBinary = (text: string) => text.includes("\0");

/** Liest höchstens `limit` Bytes und bricht den Rest der Übertragung ab. */
async function readUpTo(response: Response, limit: number): Promise<Uint8Array> {
  const reader = response.body?.getReader();
  if (!reader) return new Uint8Array(await response.arrayBuffer()).subarray(0, limit);
  const bytes = new Uint8Array(limit);
  let length = 0;
  while (length < limit) {
    const { done, value } = await reader.read();
    if (done) break;
    const chunk = value.subarray(0, limit - length);
    bytes.set(chunk, length);
    length += chunk.length;
  }
  // Ignoriert ein Server den Range-Header, hört hier auch die Übertragung der ganzen Datei auf.
  await reader.cancel();
  return bytes.subarray(0, length);
}

/**
 * Holt den Anfang der Datei unter `url`. `size` ist die Größe laut Dateiinfo der Version: Ist sie größer als
 * `TEXT_LIMIT`, geht nur der Anfang per Range-Request über die Leitung, sonst die ganze Datei.
 */
export async function fetchFileText(
  url: string,
  size: number,
  signal?: AbortSignal,
): Promise<FileText> {
  const truncated = size > TEXT_LIMIT;
  const response = await fetch(url, {
    signal,
    headers: truncated ? { Range: `bytes=0-${TEXT_LIMIT - 1}` } : undefined,
  });
  if (!response.ok) {
    throw new KisteApiError(response.status, await response.json().catch(() => undefined));
  }
  return { text: decodeText(await readUpTo(response, TEXT_LIMIT), truncated), truncated };
}

/**
 * Anfang einer Textdatei für den Text-Viewer, geladen über `source`. Der Inhalt einer Datei ändert sich nie, den Schlüssel
 * gibt die Quelle (`fileKey`; bei der Session-Quelle der Hash): Kein Neuladen nach Änderungen an Assets, und dieselbe Datei
 * in zwei Versionen kommt aus dem Cache. Deshalb auch nicht unter `ASSETS_KEY`. Hier statt in `api.ts`, damit der
 * Haupt-Bundle nichts davon mitlädt.
 */
export const fileTextQuery = (source: AssetSource, file: SourceFile) =>
  queryOptions({
    queryKey: source.fileKey(file),
    queryFn: ({ signal }) => fetchFileText(source.fileUrl(file.path), file.size, signal),
    staleTime: Number.POSITIVE_INFINITY,
  });
