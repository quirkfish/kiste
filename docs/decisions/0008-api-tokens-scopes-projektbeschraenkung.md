# ADR 0008: API-Tokens, Scopes und Projektbeschränkung

- Status: angenommen (Umsetzung #49)
- Datum: 19.10.2026

## Kontext

Agenten brauchen eigene Identitäten mit eingeschränkten, widerrufbaren Tokens (F-73), Menschen persönliche Tokens für CLI und MCP (F-74). ADR 0004 hat dafür Bearer-Tokens „nach demselben Muster (nur Hash gespeichert)“ angekündigt; bis hierher gab es nur das Admin-Token und Sessions. N-4 verlangt, dass Tokens nur gehasht gespeichert werden.

Die Rechteprüfung war verstreut: Drei Routendateien bildeten den Akteur je eigen auf die Domänenlogik ab, und nichts legte fest, welches Recht eine Route braucht. Die API hat rund 70 Operationen, dazu handregistrierte Routen (Dateien einer Version, tus-Uploads). Jede spätere Route soll ihr Recht nicht vergessen können. Projektrollen für Menschen kommen erst mit M5; bis dahin sehen angemeldete Menschen alles.

## Entscheidung

### Identitäten und Tokens

- **Agenten sind Benutzer** mit `kind = agent`: ohne Passwort, nie Admin, sie arbeiten nur mit Tokens. Anlegen (Name, Handle), umbenennen und deaktivieren dürfen nur Admin-Session und Admin-Token (`/agents`). **Umbenennen ändert nur den Namen**: Der Handle bleibt stabil, weil @Erwähnungen, der Verlauf und die Ersteller-Suche ihn verwenden.
- **`users.disabled_at`**: Ein deaktivierter Benutzer kann sich nicht anmelden (gleiche Antwort wie ein falsches Passwort), seine Sessions gelten nicht (beim Deaktivieren eines Agenten werden sie gelöscht), keines seiner Tokens gilt, und er fehlt in `GET /users`. Als Autor und Ersteller bleibt er sichtbar. Wieder aktiviert gelten seine nicht widerrufenen, nicht abgelaufenen Tokens wieder.
- **Tabelle `api_tokens`**: `user_id`, `name`, `token_sha256` (hex, eindeutig), `prefix`, `scopes` (JSON), `project_ids` (JSON, leer = alle), `expires_at` (leer = läuft nicht ab), `revoked_at`, `last_used_at`, `created_at`.
- **Format** `kiste_` + 32 Zufallsbytes als base64url (43 Zeichen). Gespeichert werden nur der SHA-256 und als sichtbares Präfix die ersten acht Zeichen nach `kiste_`, damit man ein Token in Listen wiedererkennt. Das Token steht genau einmal im Klartext in einer Antwort, beim Anlegen.
- **Widerrufen** setzt `revoked_at`; die Zeile bleibt, damit die Liste zeigt, was es gab. **`last_used_at`** wird höchstens einmal pro Minute geschrieben (N-2), wie `last_seen_at` bei Sessions einmal pro Stunde.
- **Wer verwaltet**: Jeder Mensch verwaltet seine eigenen Tokens mit seiner Session (`/tokens`); das Admin-Token hat keinen Benutzer und damit keine eigenen. Admins (Session oder Admin-Token) verwalten die Tokens von Agenten (`/agents/{id}/tokens`), mit dem Admin-Token also auch per Skript. **Tokens verwalten nie Tokens oder Agenten**, auch das persönliche Token eines Admins nicht.

### Prüfen eines Bearer-Tokens

- `authenticate` vergleicht jedes Bearer-Token zuerst in konstanter Zeit mit dem Admin-Token (wie bisher); jedes andere wird als API-Token über seinen SHA-256 gesucht, der Treffer noch einmal mit `timingSafeEqual` verglichen.
- **Kein Orakel**: Unbekannt, widerrufen, abgelaufen oder Benutzer deaktiviert ergeben dieselbe Antwort, 401 `unauthorized` mit derselben Meldung. Die Suche über den Index verrät per Laufzeit höchstens, wie viele Zeichen eines Hashes übereinstimmen; das hilft nicht, ein Token mit 256 Zufallsbits zu finden.

### Akteur

- Ein Akteur pro Request (ADR 0004), jetzt mit Herkunft, Rechten und Projekten:

  | `kind` | Herkunft | Scopes | Projekte | `isAdmin` |
  |---|---|---|---|---|
  | `admin` | Admin-Token, ohne Benutzer | alle | alle | ja |
  | `session` | Session-Cookie | alle | alle | wie das Konto |
  | `token` | API-Token | die des Tokens | die des Tokens (leer = alle) | **nie** |

- **Token-Akteure sind nie Admin**, auch nicht das persönliche Token eines Admins: Ein verlorenes CLI- oder MCP-Token soll weder Agenten anlegen noch neue Tokens ausstellen noch fremde Kommentare ändern können. Admin-Aktionen brauchen eine Admin-Session oder das Admin-Token. `user.isAdmin` bleibt das Merkmal des Kontos.
- `actingUser(actor)` ist die einzige Abbildung auf die Domänenlogik (handelnder Benutzer, Admin-Rechte); sie ersetzt die drei früheren je Route.
- **`GET /auth/me`** geht mit jedem Akteur, auch mit einem Token ohne passenden Scope (Grundlage für `kiste whoami`, #53): Art der Anmeldung (`auth`), Benutzer (`null` beim Admin-Token), `isAdmin` dieses Requests, Scopes, Projekte und das benutzte Token (Name, Präfix, Ablauf).

### Scopes

- Drei Scopes (F-73): **`read`** liest (auch Dateien, Renditions, Kommentare, Verlauf); **`write`** legt an, lädt hoch (`/blobs`, tus), ändert, archiviert, verschiebt, setzt Status und Tags, markiert, übernimmt und erzeugt Renditions neu; **`comment`** legt Kommentare an, ändert, löscht, erledigt und öffnet sie wieder.
- **Eine zentrale Tabelle** `ROUTE_ACCESS` (`apps/server/src/scopes.ts`), Schlüssel: registrierte Methode und Pfad der Route, wie Hono ihn kennt (`GET /api/v1/assets/:id`, `ALL /api/v1/uploads/*`). Werte: `public` (ohne Anmeldung), `any` (jeder Akteur), `no-token` (nie mit API-Token) oder Scope plus Projektregel.
- **Die Middleware `authorize`** läuft direkt nach `authenticate`. Session und Admin-Token gehen durch, ihre Rechte prüfen die Routen. Ein Token ohne Scope bekommt 403 `insufficient_scope` mit `WWW-Authenticate: Bearer error="insufficient_scope", scope="…"` (RFC 6750), bevor der Handler oder die Validierung läuft. Bei `no-token` 403 `token_not_allowed`.
- **Fail closed**: Hat eine registrierte API-Route keinen Eintrag, bekommt jedes Token 403 `token_not_allowed`. Ein Test zählt alle registrierten Routen auf, auch die handregistrierten, und schlägt fehl, wenn eine fehlt oder ein Eintrag zu keiner Route gehört. Welche Route einen Request beantwortet, ermittelt die Middleware aus den passenden Routen: die erste unter `/api/v1`, die keine der mit `apiMiddleware` markierten Middlewares ist. Auch ein späteres `router.all("/*")` wäre damit eine Route, die einen Eintrag braucht.
- Die Tabelle legt auch die öffentlichen Routen fest (`PUBLIC_ROUTES` für `authenticate`).

### Projektbeschränkung

- `project_ids` liegt als JSON-Array am Token, keine Verknüpfungstabelle. Beim Anlegen gehen IDs oder Slugs; gespeichert werden geprüfte IDs. Leer heißt: alle Projekte.
- **Eine Prüfung** `mayAccessProject(actor, projectId)` (`apps/server/src/access.ts`); die Filter der Core-Funktionen nehmen dieselbe Liste erlaubter Projekte (`projectIds` bei `listAssets`, `searchAssets`, `suggestTags`, `listProjects`, `getProject`, `getAssetByRef`, nicht Teil der API).
- **Fremd heißt 404, nicht 403**, mit genau der Antwort, die die Route für ein unbekanntes Objekt gibt: So verrät ein beschränktes Token nicht, ob es ein Projekt oder Asset gibt.
- Die Tabelle nennt je Route die **Projektregel**:
  - `path`: Der Pfad nennt das Objekt (`/projects/{project}`, `/assets/{id}`, `/candidate-sets/{id}`, `/comments/{id}`). `authorize` sucht dessen Projekt; fremd oder unbekannt ergibt 404 „Projekt/Asset/Kandidaten-Set/Kommentar nicht gefunden“, bevor der Handler läuft.
  - `handler`: Projekt aus Query oder Body oder eine Liste. `GET /projects`, `GET /assets`, `GET /search` und `GET /tags` filtern; `?project=`, `POST /assets` und das Ziel von `POST /assets/{id}/move` (die Quelle prüft der Pfad) ergeben 404 wie ein unbekanntes Projekt; ein fremdes Ziel-Asset beim Übernehmen 422 wie ein unbekanntes. **Beschränkte Tokens legen keine Projekte an** (403 `token_not_allowed`): Sie kämen an das neue Projekt selbst nicht heran.
  - `none`: Die Route hat kein Projekt (`/users`, `/blobs`, `/uploads`).
- **Blob-Routen ohne Projekt**: `GET /blobs/{sha256}` braucht `read`, `PUT /blobs` und tus `write`, aber keine Projektprüfung. Blobs sind inhaltsadressiert und dedupliziert, gehören also oft zu Versionen mehrerer Projekte; ein frisch hochgeladener Blob gehört noch zu gar keiner Version, weil der Upload vor dem Anlegen der Version kommt. Den SHA-256 einer Datei kennt nur, wer die Datei hat oder ihn aus einer Antwort kennt, die er sehen durfte. Eine Prüfung über alle Versionen und Renditions je Download kostete eine Abfrage mit Joins und brächte wenig.

### Statusregel

- Akteure, deren Benutzer `kind = agent` hat, setzen nur `draft` und `review` (Entscheidung Rainer, 19.10.2026); `approved` und `rejected` ergeben 403 `agent_status_forbidden`, auch wenn die Version schon diesen Status hat. Die Regel liegt in `setVersionStatus` (Core) und gilt damit für jeden Weg, nicht nur für Tokens.

### Fehlercodes

Neu: `insufficient_scope`, `token_not_allowed`, `admin_required` (403 für Agenten-Verwaltung ohne Admin-Rechte; bisher hätte die Web-UI dafür die CSRF-Meldung von `forbidden` gezeigt) und `agent_status_forbidden`, mit Texten auf Deutsch und Englisch in der Web-UI. `DomainError` hat dafür einen optionalen genaueren Grund (`reason`), den die API statt `code` meldet.

## Begründung

- **Eine Tabelle statt Scopes an jeder Route:** Ein Ort, an dem man in einem Review alle Rechte auf einmal sieht; die handregistrierten Routen ohne `createRoute` gehören genauso dazu. Der Test erzwingt Vollständigkeit, die Laufzeit sperrt im Zweifel.
- **Prüfung vor dem Handler:** Ein Token ohne Scope erfährt nichts über Objekte, nicht einmal, ob eine ID gültig ist. Die Pfadregel deckt die meisten projektbezogenen Routen ab, ohne dass ein Handler daran denken muss.
- **404 für fremde Projekte:** Bei IDs, Slugs und Referenzen wäre 403 ein Hinweis, dass es das Objekt gibt.
- **JSON statt Verknüpfungstabelle:** Ein Token hat wenige Projekte, gelesen wird die Liste nur zusammen mit dem Token; abgefragt wird nie „welche Tokens dürfen Projekt X“.
- **Hash als Schlüssel:** Mit 256 Zufallsbits genügt der SHA-256 als eindeutiger Schlüssel; eine Token-ID im Token selbst bräuchte es nicht.

## Verworfen

- **Scope als Angabe an `createRoute`** (OpenAPI-Erweiterung): verteilt auf acht Dateien, und die handregistrierten Routen hätten sie nicht.
- **403 statt 404 für fremde Projekte:** verrät die Existenz (siehe Begründung).
- **Feinere Scopes** (`upload`, `status`, `admin`): F-73 nennt lesen, schreiben, kommentieren; feinere Rechte kommen, wenn ein Anwendungsfall sie braucht.
- **Admin-Rechte für Tokens von Admins:** Rechteausweitung über ein verlorenes Token; Admin-Arbeit geht über die Web-UI oder das Admin-Token.
- **Projektprüfung auch für Sessions:** Das sind Projektrollen (F-72, M5); `mayAccessProject` ist die Stelle, an der sie andocken.

## Konsequenzen

- **Jede neue Route braucht einen Eintrag in `ROUTE_ACCESS`**, sonst schlägt `access.test.ts` fehl und Tokens bekommen 403. Nimmt eine Route ihr Projekt aus Query oder Body, steht sie auf `handler` und muss selbst prüfen oder filtern (`accessibleProject`, `allowedProjects`, `mayAccessProject`).
- Die OpenAPI-Beschreibung nennt den Scope einer Route nicht maschinenlesbar; die Tabelle ist die Quelle.
- Ein Token ohne `read` kann nur, wofür es einen Scope hat, und `GET /auth/me`; Kommentare lesen braucht `read`.
- Wer eine Datei besitzt, kann mit jedem Token mit `read` oder `write` prüfen, ob es sie in Kiste gibt (`GET /blobs/{sha256}`, `If-None-Match`); das ist der Preis der Deduplizierung über Projekte.
- Lesende Requests schreiben höchstens einmal pro Minute und Token `last_used_at`.
- Widerrufene und abgelaufene Tokens bleiben in der Tabelle; Aufräumen braucht es erst bei vielen Tokens.
- Vorsignierte URLs (#52) prüfen beim Einlösen das Token des Ausstellers erneut: widerrufen, abgelaufen, Benutzer deaktiviert, Scope, Projekt.
- ADR 0004 ist damit angenommen; sein Actor `{ kind: "admin" } | { kind: "user" }` ist durch die Tabelle oben ersetzt.
