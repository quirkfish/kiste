# ADR 0008: API-Tokens, Scopes und Projektbeschränkung

- Status: angenommen (Umsetzung #49; Abschnitt MCP mit #56); Projektrollen, die Projektprüfung für Sessions (Akteur-Tabelle, Blob-Routen) und die Mindestrolle je Route regelt [ADR 0016](0016-projektrollen-und-mitgliedschaft.md), Konten und deaktivierte Benutzer [ADR 0017](0017-konten-einladung-und-reset.md), das Protokoll der Änderungen [ADR 0018](0018-audit-log.md)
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
- **Eine zentrale Tabelle** `ROUTE_ACCESS` (`apps/server/src/scopes.ts`), Schlüssel: registrierte Methode und Pfad der Route, wie Hono ihn kennt (`GET /api/v1/assets/:id`, `ALL /api/v1/uploads/*`). Werte: `public` (ohne Anmeldung), `any` (jeder Akteur), `no-token` (nie mit API-Token) oder Scope plus Projektregel; verlangt eine Route mehrere Scopes (der Ausgang eines Laufs: `write` und `comment`, ADR 0014), braucht ein Token alle.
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

### MCP (#56)

- **`/mcp`** (F-63, ADR 0001): Streamable HTTP im Server-Prozess, mit `@modelcontextprotocol/sdk`. **Zustandslos**: je Request ein neuer MCP-Server samt Transport, keine Sitzungs-ID, Antworten als JSON statt SSE. Nur `POST`; `GET` (SSE-Strom) und `DELETE` (Sitzung beenden) gibt es ohne Sitzung nicht, sie bekommen 405, wie es die Spezifikation erlaubt.
- **MCP-Werkzeuge sind API-Aufrufe des Tokens.** Jedes Werkzeug ruft die REST-API der eigenen App auf (`app.request`, ohne Netzwerk) und schickt dabei genau den `Authorization`-Header des MCP-Requests mit, sonst nichts von ihm (keine Cookies, kein `Origin`). Damit gelten Scope-Tabelle, Projektbeschränkung, Statusregel, Validierung, Idempotenz (ADR 0011) und Fehlercodes der Routen unverändert; kein Werkzeug hat eine eigene Rechteprüfung oder greift an der API vorbei auf die Datenbank zu. Die Request-ID des MCP-Requests geht mit, das Log zeigt die Aufrufe eines Werkzeugs zusammen.
- Ein Werkzeug darf so höchstens, was **alle seine Aufrufe zusammen** brauchen: Werkzeuge mit einer Referenz `projekt/asset` (oder einer ID) lösen sie über `GET /assets/by-ref` bzw. `GET /assets/{id}` auf und brauchen deshalb auch `read`, etwa `upload_version` (`read` und `write`) oder `add_comment` (`read` und `comment`). Nur `resolve_comment` ist ein einzelner Aufruf (`comment`). Die Beschreibungen nennen die Scopes.
- **Anmeldung am Endpunkt** mit derselben Logik wie die API (`bearerActor`): ein gültiges Bearer-Token, sonst 401 mit `WWW-Authenticate`. **Cookies zählen nicht**, auch nicht mit passendem `Origin`: Ein Browser schickt das Token nie von selbst, CSRF ist damit ausgeschlossen, und ein Preflight (`OPTIONS`) bekommt ebenfalls 401 ohne CORS-Header.
- **Das Admin-Token bekommt 403 `api_token_required`**. `GET /feedback/open` lehnt es aus demselben Grund ab, aber mit 403 `forbidden` („Offenes Feedback gibt es nur für Benutzer“); den Code `api_token_required` gibt es nur am MCP-Endpunkt. Es hat keinen Benutzer, dem Kiste Uploads, Kommentare und offenes Feedback zuordnen kann (Ersteller und Autor wären leer, `list_open_feedback` ginge nie), es könnte freigeben und verwerfen, und es gehört nicht in die Konfiguration eines Agenten, die oft als Klartext in einer Datei liegt (`.mcp.json`). Für MCP gibt es Agenten-Tokens mit Scopes und Projekten, für Menschen persönliche Tokens.
- **Außerhalb der Scope-Tabelle**, wie `GET /cli/kiste.mjs` (ADR 0010): `/mcp` liegt nicht unter `/api/v1`, und die Rechte prüfen die API-Routen, die die Werkzeuge aufrufen. Registriert vor der Web-App, bekommt es weder die CSP der App-Shell noch den SPA-Fallback; jede Antwort ist JSON.
- **Body-Limit** 2 MB wie das JSON-Limit der API (`JSON_BODY_LIMIT`); größer ergibt 413, bevor etwas geparst wird. Dateien gehen nie durch MCP, sondern über vorsignierte URLs (ADR 0009).
- **Ausgaben** sind kompaktes JSON als Text: Referenzen und absolute Links in die Web-UI statt interner Felder, Benutzer als Handle, keine rohen Metadaten (`auto.raw`), freie Werte (Herkunft, eigene Metadaten) über 2000 Zeichen als Hinweis. **Fehler** sind Text mit Code und HTTP-Status der API (`Error insufficient_scope (HTTP 403): …`), bei bekannten Codes mit einem Hinweis auf Englisch, und `isError`. Beschreibungen und Hinweise sind Englisch wie die Ausgaben der CLI; die Meldungen des Servers bleiben Deutsch.
- **Werkzeuge mit `idempotencyKey`** reichen ihn als `Idempotency-Key` an die Route weiter (`create_asset`, `create_candidate_set`, `upload_version` über `POST /upload-intents`), **je Werkzeug in eigenem Namensraum**: `<werkzeug>:<schlüssel>`, bei `add_candidates` (eine Anfrage je Datei) `add_candidates:<schlüssel>:<n>` mit der Position in der Liste ab 1. `upload_version` und `add_candidates` rufen dieselbe Route mit demselben Akteur auf; mit dem Schlüssel unverändert und nur einer angehängten Nummer wäre `x-1` bei `upload_version` der erste Eintrag von `x` bei `add_candidates` (422 `idempotency_key_reused` statt einer URL). Der Schlüssel eines Werkzeugs ist deshalb höchstens 200 Zeichen lang. Keine Werkzeuge für Agenten, Tokens oder andere Verwaltung.
- **Teilerfolg bei `add_candidates`:** Lehnt die API einen Eintrag ab, gelten die URLs der Einträge davor. Der Fehler nennt den Eintrag, und als zweiter Inhalt kommen die schon ausgestellten URLs mit (JSON, samt Hinweis, wie es weitergeht), damit ein Agent ohne `idempotencyKey` sie nicht verliert; mit Schlüssel bekommt er sie nach dem Berichtigen mit demselben Schlüssel und derselben Liste unverändert wieder.
- **`resolve_comment` gibt keinen Link und keine Referenz zurück**, nur ID, Asset-ID, Version und Zustand: Beides bräuchte einen weiteren Aufruf mit `read`, und das Werkzeug soll mit `comment` allein gehen.
- **`/.well-known/*` antwortet mit 404 (JSON)** statt mit der Web-App: MCP-Clients wie Claude Code suchen nach einem 401 dort OAuth-Metadaten (`oauth-protected-resource`, `oauth-authorization-server`); die App-Shell (200, HTML) sähe aus wie kaputte Metadaten. Kiste bietet kein OAuth. Der 401 von `/mcp` bleibt deshalb eine schlichte Bearer-Aufforderung (`WWW-Authenticate: Bearer realm="kiste"`, wie die API), ohne `resource_metadata`: Dieser Parameter zeigte auf Metadaten, die es nicht gibt.
- Eingaben der Werkzeuge kommen aus denselben Zod-Schemas wie die der Routen (`schemas.ts`); die Beschreibungen der Parameter sind eigene, für Agenten.
- Neuer Fehlercode: `api_token_required` (403), nur am MCP-Endpunkt.

## Begründung

- **Eine Tabelle statt Scopes an jeder Route:** Ein Ort, an dem man in einem Review alle Rechte auf einmal sieht; die handregistrierten Routen ohne `createRoute` gehören genauso dazu. Der Test erzwingt Vollständigkeit, die Laufzeit sperrt im Zweifel.
- **Prüfung vor dem Handler:** Ein Token ohne Scope erfährt nichts über Objekte, nicht einmal, ob eine ID gültig ist. Die Pfadregel deckt die meisten projektbezogenen Routen ab, ohne dass ein Handler daran denken muss.
- **404 für fremde Projekte:** Bei IDs, Slugs und Referenzen wäre 403 ein Hinweis, dass es das Objekt gibt.
- **JSON statt Verknüpfungstabelle:** Ein Token hat wenige Projekte, gelesen wird die Liste nur zusammen mit dem Token; abgefragt wird nie „welche Tokens dürfen Projekt X“.
- **Hash als Schlüssel:** Mit 256 Zufallsbits genügt der SHA-256 als eindeutiger Schlüssel; eine Token-ID im Token selbst bräuchte es nicht.
- **MCP über die eigene API statt über Core-Funktionen:** Die Prüfungen stehen an einer Stelle; ein Werkzeug, das Logik nachbaut, vergäße früher oder später eine (Projekt eines Ziel-Assets, Idempotenz, Statusregel). F-60 verlangt die REST-API als einzige Schnittstelle, auch für MCP. Der Umweg kostet je Aufruf ein Routing in derselben App, kein Netzwerk.
- **Zustandslos:** Kein Sitzungsspeicher im Prozess, der nach einem Neustart fehlt oder wächst; jede Anfrage trägt ihr Token. Benachrichtigungen vom Server an den Agenten, für die es Sitzungen bräuchte, gibt es nicht.

## Verworfen

- **Scope als Angabe an `createRoute`** (OpenAPI-Erweiterung): verteilt auf acht Dateien, und die handregistrierten Routen hätten sie nicht.
- **403 statt 404 für fremde Projekte:** verrät die Existenz (siehe Begründung).
- **Feinere Scopes** (`upload`, `status`, `admin`): F-73 nennt lesen, schreiben, kommentieren; feinere Rechte kommen, wenn ein Anwendungsfall sie braucht.
- **Admin-Rechte für Tokens von Admins:** Rechteausweitung über ein verlorenes Token; Admin-Arbeit geht über die Web-UI oder das Admin-Token.
- **Projektprüfung auch für Sessions:** Das sind Projektrollen (F-72, M5); `mayAccessProject` ist die Stelle, an der sie andocken.
- **MCP mit Sitzungen und SSE:** brächte Zustand im Prozess für nichts, was die Werkzeuge brauchen.
- **Admin-Token für MCP zulassen:** siehe oben; Skripte mit dem Admin-Token nehmen die API.
- **Werkzeuge ohne `read` für Referenzen** (nur mit IDs arbeiten): Agenten kennen Assets als `projekt/asset`, und ein Agent ohne `read` kann sein Feedback ohnehin nicht lesen.

## Konsequenzen

- **Jede neue Route braucht einen Eintrag in `ROUTE_ACCESS`**, sonst schlägt `access.test.ts` fehl und Tokens bekommen 403. Nimmt eine Route ihr Projekt aus Query oder Body, steht sie auf `handler` und muss selbst prüfen oder filtern (`accessibleProject`, `allowedProjects`, `mayAccessProject`).
- Die OpenAPI-Beschreibung nennt den Scope einer Route nicht maschinenlesbar; die Tabelle ist die Quelle.
- Ein Token ohne `read` kann nur, wofür es einen Scope hat, und `GET /auth/me`; Kommentare lesen braucht `read`.
- Wer eine Datei besitzt, kann mit jedem Token mit `read` oder `write` prüfen, ob es sie in Kiste gibt (`GET /blobs/{sha256}`, `If-None-Match`); das ist der Preis der Deduplizierung über Projekte.
- Lesende Requests schreiben höchstens einmal pro Minute und Token `last_used_at`.
- Widerrufene und abgelaufene Tokens bleiben in der Tabelle; Aufräumen braucht es erst bei vielen Tokens.
- Vorsignierte URLs (#52) prüfen beim Einlösen das Token des Ausstellers erneut: widerrufen, abgelaufen, Benutzer deaktiviert, Scope, Projekt.
- ADR 0004 ist damit angenommen; sein Actor `{ kind: "admin" } | { kind: "user" }` ist durch die Tabelle oben ersetzt.
- Ein neues MCP-Werkzeug braucht keinen Eintrag in `ROUTE_ACCESS`, aber jede Route, die es aufruft. Was eine Route prüft, gilt damit auch über MCP; was sie nicht prüft, auch nicht.
- Für Claude Code: `claude mcp add --transport http kiste <KISTE_PUBLIC_URL>/mcp --header "Authorization: Bearer <token>"` (README).
