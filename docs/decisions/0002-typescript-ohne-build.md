# ADR 0002: TypeScript ohne Build-Schritt für Node-Pakete

- Status: angenommen (18.10.2026, im Rahmen von #1)
- Datum: 18.10.2026

## Kontext

Server, Core, API-Paket und CLI laufen auf Node.js 24. Node entfernt TypeScript-Typen seit 22.18/23.6 standardmäßig selbst („Type Stripping“). Ein eigener Build (tsc-Ausgabe, Bundler) für jedes Paket brächte Konfiguration, `dist`-Ordner und eine Build-Reihenfolge im Monorepo.

## Entscheidung

- Node-Pakete werden nicht übersetzt: `node src/index.ts` im Betrieb, `node --watch src/index.ts` in der Entwicklung.
- Workspace-Pakete exportieren ihren Quelltext (`"exports": "./src/index.ts"`).
- `tsc` prüft nur Typen (`noEmit`). Pflicht-Optionen: `erasableSyntaxOnly`, `verbatimModuleSyntax`, `allowImportingTsExtensions`.
- Folge für den Code: relative Imports mit `.ts`-Endung; keine `enum`, `namespace` oder Parameter-Properties.
- Die Web-App wird weiterhin von Vite gebaut.
- Ausnahme: Die CLI wird zu einer Datei gebündelt, die der Server ausliefert (ADR 0010).

## Konsequenzen

- Keine Build-Reihenfolge, kein `dist` für Node-Pakete; Stacktraces zeigen die Quellzeilen.
- Node führt keine `.ts`-Dateien unterhalb von `node_modules` aus. Wird `@kiste/cli` später auf npm veröffentlicht (M7), braucht es dafür einen eigenen Build.
