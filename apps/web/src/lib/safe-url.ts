/** Schemata, die ein Link in gerendertem Markdown haben darf. */
const LINK_PROTOCOLS = ["http:", "https:", "mailto:"];

/**
 * Die Adresse, wenn ein Link aus Nutzer-Markdown ihr folgen darf, sonst `undefined`. Erlaubt sind nur absolute
 * Adressen mit `http:`, `https:` oder `mailto:`. Alles andere, vor allem `javascript:`, `data:` und `vbscript:`
 * (auch mit Leerraum, Tabs oder Zeilenumbrüchen im Schema, die der URL-Parser verwirft), aber ebenso relative
 * und protokollrelative Adressen (`//host`), die in der App nirgends hinführen, bleibt Text.
 */
export function safeUrl(url: string): string | undefined {
  try {
    return LINK_PROTOCOLS.includes(new URL(url).protocol) ? url : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Das Ziel eines In-Page-Links (`#abschnitt`, ohne `#` und URL-dekodiert), sonst `undefined`. Ein solcher Link führt
 * nirgends hin als in dasselbe Dokument: Er ist ungefährlich, aber kein Fall für `safeUrl`.
 */
export function pageAnchor(url: string): string | undefined {
  if (!url.startsWith("#") || url.length < 2) return undefined;
  try {
    return decodeURIComponent(url.slice(1));
  } catch {
    return url.slice(1);
  }
}
