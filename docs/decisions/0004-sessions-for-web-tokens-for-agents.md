# ADR 0004: Sessions für die Web-UI, Tokens für Skripte und Agenten

- Status: angenommen; Tokens, Scopes und Projektbeschränkung regelt [ADR 0008](0008-api-tokens-scopes-and-project-restriction.md), die Rolle im Akteur [ADR 0016](0016-project-roles-and-membership.md), weitere Konten, Passwort-Reset und Änderungen an Ersteinrichtung und Sperre [ADR 0017](0017-accounts-invitation-and-reset.md), das Audit-Log [ADR 0018](0018-audit-log.md)
- Datum: 18.10.2026

## Kontext

Bis M1 schützt nur ein Admin-Token (#8) die API. Web-UI (M2), Kommentar-Autoren (M3) und Agenten-Tokens (M4) brauchen Identitäten, deshalb kommen lokale Konten (F-70) aus M5 nach vorn (#34). N-4 verlangt Argon2id für Passwörter, nur gehashte Tokens und CSRF-Schutz.

Menschen arbeiten im Browser, Skripte und Agenten über REST, CLI und MCP. Ein Token im `localStorage` des Browsers wäre per XSS auslesbar; ein Cookie lässt sich per `HttpOnly` vor Skripten verbergen, braucht dafür aber CSRF-Schutz.

## Entscheidung

- **Web-UI: Session-Cookie.** `POST /api/v1/auth/login` setzt `kiste_session` (`HttpOnly`, `SameSite=Lax`, `Path=/`, `Secure` bei `https`-`KISTE_PUBLIC_URL`). Das Token sind 32 Zufallsbytes; die Tabelle `sessions` speichert nur dessen SHA-256. Laufzeit 30 Tage, gleitend verlängert; geschrieben wird höchstens einmal pro Stunde (N-2).
- **Skripte und Agenten: `Authorization: Bearer`.** Jetzt nur das Admin-Token; persönliche und Agenten-Tokens folgen in M4 nach demselben Muster (nur Hash gespeichert), siehe ADR 0008.
- **Ein Actor pro Request.** Die Middleware macht aus Bearer-Token oder Cookie einen `actor`: `{ kind: "admin" }` oder `{ kind: "user", id, isAdmin }` (seit ADR 0008 `admin`, `session` oder `token`, mit Scopes und Projekten). Hat ein Request beides, gilt das Bearer-Token.
- **CSRF:** Ändernde Requests (alles außer GET/HEAD/OPTIONS) mit Cookie oder `Origin`-Header müssen genau den Origin von `KISTE_PUBLIC_URL` tragen, sonst 403. Browser schicken `Origin` bei solchen Requests immer mit. Hono `csrf()` prüft nur Formular-Content-Types; die eigene Prüfung gilt auch für JSON und Uploads. Weil auch `POST /auth/login` geprüft wird, ist Login-CSRF abgedeckt. Bearer-Requests sind ausgenommen: Browser senden das Token nie von selbst.
- **Passwörter:** Argon2id über `@node-rs/argon2` (MIT, vorkompilierte Binaries für glibc und musl, kein Build-Schritt) mit dessen Standardwerten (19 MiB, 2 Durchläufe, OWASP-Empfehlung).
- **Durchprobieren:** Nach 10 Fehlversuchen pro Handle innerhalb von 15 Minuten ist der Handle 15 Minuten gesperrt (429), im Speicher des Prozesses. Unbekannte Handles bekommen dieselbe Antwort wie falsche Passwörter und werden gegen einen Dummy-Hash geprüft.
- **Ersteinrichtung:** `POST /api/v1/setup` legt den ersten Menschen als Admin an und verlangt das Admin-Token, sonst würde Admin, wer den Server zuerst erreicht. Danach 409.

## Konsequenzen

- `KISTE_PUBLIC_URL` muss die Adresse sein, unter der Browser Kiste öffnen. Sonst scheitern ändernde Requests aus der Web-UI mit 403. In der Entwicklung mit Vite: `KISTE_PUBLIC_URL=http://localhost:5173`.
- Die Sperre ist pro Prozess und nach einem Neustart leer. Bei mehreren Instanzen müsste sie in die Datenbank.
- Ein Angreifer kann einen bekannten Handle durch Fehlversuche 15 Minuten lang sperren. Das ist der übliche Preis dieser Sperre.
- Abgelaufene Sessions räumt das nächste Login weg; einen eigenen Aufräum-Job gibt es nicht.
- OIDC (später) setzt nach erfolgreicher Anmeldung dieselbe Session; Cookie und Middleware bleiben.
