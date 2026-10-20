# ADR 0017: Konten, Einladungen und Passwort-Reset

- Status: angenommen (M5, Freigabe Rainer 20.10.2026; Umsetzung in den Issues des Meilensteins M5)
- Datum: 20.10.2026

## Kontext

F-70 und F-71 verlangen Konten für mehrere Menschen: Einladung per Link durch Admins, Passwort-Reset durch Admin. Heute entsteht genau ein Mensch per API, der erste Admin über `POST /setup` (ADR 0004); Agenten legt `POST /agents` an (ADR 0008). Weitere Menschen gibt es nur als direkten Insert in Tests (`testing.ts`, `createMember` im E2E). Es gibt kein Anlegen, Bearbeiten, Deaktivieren oder Herabstufen von Menschen und keinen Weg, das Passwort eines anderen zu setzen; das Admin-Token darf nicht einmal `POST /auth/password`. Verliert der einzige Admin sein Passwort, hilft nur ein Eingriff in die Datenbank. Die Projektrollen (ADR 0016) machen weitere Konten erst nötig.

Dazu kommen Lücken im Bestehenden, die ein zweiter Anlegeweg sonst vervielfacht: Die Mindestlänge des Passworts (`PASSWORD_MIN_LENGTH`, 8) prüft nur die Route (`NewPassword` in `routes/auth.ts`), nicht der Core: `createFirstAdmin` und `setPassword` prüfen nichts. `createFirstAdmin` prüft anders als `createAgent` nicht, ob der Handle vergeben ist: Legt das Admin-Token vor dem Setup einen Agenten an (`setupRequired` zählt nur Menschen) und der Setup wählt denselben Handle, wirft SQLite einen UNIQUE-Fehler, den `onError` nicht kennt (500 `internal_error`; über HTTP nachgestellt: `POST /agents`, dann `POST /setup` mit demselben Handle). Reservierte Handles gibt es nicht. Der Fehlversuchs-Guard entsteht in `authRoutes` und ist von außen nicht rücksetzbar. Der Request-Logger schreibt bei jedem Request den Pfad (nie Query, Body oder Fragment); ein Token im Pfad stünde im Log, auch in jedem Reverse-Proxy-Log.

Dieses ADR ergänzt ADR 0004 (Ersteinrichtung, Sessions, Sperre) und ADR 0008 (Akteure, deaktivierte Benutzer, Widerruf von Tokens) und ersetzt keine ihrer Entscheidungen; geändert werden nur zwei Einzelheiten von ADR 0004: die Prüfungen bei der Ersteinrichtung (Handle, Passwortlänge) und dass die Sperre von außen rücksetzbar ist. N-4 gilt unverändert; N-5 verlangt, dass es ohne externe Dienste geht, und E-Mail-Versand bleibt P2 (F-71): Den Link gibt der Admin über einen Kanal seiner Wahl weiter.

## Entscheidung

### Wege zu einem Konto

| Konto | Weg | Wer |
|---|---|---|
| erster Mensch | `POST /setup` (ADR 0004; Handle- und Passwortregeln wie unten) | Admin-Token, einmalig |
| weitere Menschen | Einladung (`account_links.kind = invite`) | globale Admins: Admin-Session oder Admin-Token (`adminOnly`) |
| Agenten | `POST /agents` (ADR 0008) | globale Admins |

- Kein Startpasswort, keine Selbstregistrierung, keine Links für mehrere Personen. Einladen dürfen nur globale Admins. Projekt-Admins tragen Menschen ein, die sie über `GET /users` sehen (also aus einem anderen ihrer Projekte, ADR 0016); alle anderen, vor allem neue Konten, trägt ein globaler Admin ein: mit der Einladung samt Mitgliedschaften oder über `POST /projects/{project}/members` (ADR 0016).
- **Agenten werden nicht eingeladen**, haben kein Passwort und deshalb keinen Reset-Link; ein Agent als Ziel einer `/accounts`-Route ist 404, spiegelbildlich dazu, dass `getAgent` Menschen ablehnt. Agenten haben keine Mitgliedschaften (ADR 0016).
- **Die Einladung ist einmalig und nie mit Admin-Flag.** Befördert wird danach per `PATCH /accounts/{id}`. Optional trägt sie Mitgliedschaften `[{ project, role }]` (Projekt als ID oder Slug, Rolle eine der vier Projektrollen aus ADR 0016, höchstens 100, ein Projekt höchstens einmal); beim Ausstellen gilt: unbekanntes oder doppeltes Projekt 422 `invalid`, eine Rolle außerhalb der vier und mehr als 100 Einträge 400, ein archiviertes Projekt ist gültig. Die Mitgliedschaften entstehen in der Transaktion der Kontoanlage über `setMember` (ADR 0016), das dafür eine Verbindung oder Transaktion (`Conn`) nimmt. Ohne Mitgliedschaft sieht das neue Konto nichts. Ein Projekt, das es bei der Annahme nicht mehr gibt, wird übersprungen statt die Annahme scheitern zu lassen (heute unmöglich: Projekte werden nur archiviert, Löschen kommt mit F-94).
- **Der Eingeladene wählt Handle und Name bei der Annahme.** Der Admin kann einen Namen vorschlagen (`suggestedName`), keinen Handle reservieren; eine Reservierung bräuchte einen zweiten Namensraum aus offenen Einladungen. Die Web-UI belegt den Handle mit `suggestHandle(name)` vor.
- **Passwort-Reset ist ein einmaliger Link** aus derselben Tabelle (`kind = reset`), kein Zwischenpasswort: Kein Admin kennt je ein Passwort, und es braucht kein Flag „beim ersten Login ändern“.

### Tabelle `account_links` (Migration `account_links`, nächste freie Nummer)

| Spalte | Typ | Bedeutung |
|---|---|---|
| `id` | text, PK | UUIDv7 (`newId`) |
| `kind` | text, not null | `invite` oder `reset` |
| `token_sha256` | text, not null, unique | SHA-256 des Tokens, hex (wie `api_tokens`) |
| `user_id` | text → `users`, null | nur `reset`: das Konto |
| `created_by` | text → `users`, null | Aussteller; `null` = Admin-Token |
| `note` | text, not null, Standard `''` | Notiz für die Admin-Liste, höchstens 200 Zeichen; der Empfänger sieht sie nie |
| `suggested_name` | text, null | nur `invite`: Vorbelegung des Namens |
| `memberships` | json, not null, Standard `[]` | nur `invite`: `[{ projectId, role }]`, gespeichert sind geprüfte IDs |
| `expires_at` | integer (ms), not null | |
| `used_at` | integer (ms), null | |
| `used_by` | text → `users`, null | `invite`: der neue Benutzer; `reset`: dasselbe Konto |
| `revoked_at` | integer (ms), null | |
| `created_at` | integer (ms), not null | |

Indizes `account_links_user` (`user_id`) und `account_links_expires` (`expires_at`); `CHECK ((kind = 'reset') = (user_id IS NOT NULL))` (die erste CHECK-Bedingung im Schema: Erzeugt `drizzle-kit` sie nicht, steht sie von Hand in der SQL-Datei, und ein Test belegt sie). **Absichtlich kein `is_admin` und kein `handle` in der Tabelle:** Ein Link kann weder ein Admin-Konto noch einen vorab vergebenen Namen tragen. Eine Tabelle statt zwei, weil Erzeugung, Hash-Suche, Einmaligkeit, Ablauf und Widerruf gleich sind; nur die Annahme verzweigt (die Admin-Liste zeigt `invite` unter `/invitations`, einen offenen `reset` am Konto). Die Migration legt nur die Tabelle an; Daten sind nicht zu übertragen (heute gibt es nur den ersten Admin). Die Tabelle `project_members` (ADR 0016, Migration 0021) liegt vor ihr, die Annahme kann also von Anfang an Mitgliedschaften schreiben. Die Nummer der eigenen Migration vergibt `drizzle-kit` beim Erzeugen.

### Token und Link

- **Format**: `inv_` (Einladung) bzw. `rst_` (Reset) plus 32 Zufallsbytes als base64url (43 Zeichen), also 256 Bit. Nicht `kiste_`: Ein Link-Token soll nie wie ein API-Token aussehen, und ein verwechseltes gilt nirgends.
- **Gespeichert wird nur der SHA-256** (hex); gesucht wird über den Unique-Index, der Treffer mit `timingSafeEqual` bestätigt (wie bei API-Tokens, ADR 0008). Kein Argon2: Das Geheimnis hat 256 Bit. Das Token steht **genau einmal im Klartext** in der Antwort der Ausstellung (`token` und `url`); „Link erneut anzeigen“ gibt es nicht, der Admin widerruft und stellt neu aus.
- **Link**: `<KISTE_PUBLIC_URL>/einladung#t=<token>`, für beide Arten (die Seite richtet sich nach der Art, die `lookup` meldet). Er entsteht aus `KISTE_PUBLIC_URL`, nie aus dem `Host`-Header. Die Seite `/einladung` hat **keinen Pfadparameter**: Eine Route mit dem Token im Pfad legte es in das Request-Log und in jedes Proxy-Log.
- **Token im Fragment, Annahme per `POST` mit Token im Body.** Ein Fragment geht nie an den Server; die Seite liest es einmal (unabhängig vom Rendern), entfernt es aus der Adresse und hält es nur im Speicher der Komponente: nie im Query-Cache, nie in `localStorage` oder `sessionStorage`, nie in einer Adresse. Ein Neuladen danach zeigt den Fehlerzustand; der Link aus der Nachricht öffnet erneut, er verbraucht sich erst bei der Annahme. Weder der Request-Logger noch ein Proxy sehen das Token; die App-Shell setzt außerdem `Referrer-Policy: same-origin`. Ein Test hängt einen Logger-Spy an und verlangt, dass das Token in keiner Logzeile und in keiner Antwort außer der Ausstellung steht, auch nicht in den `details` eines `validation_failed` (zum Beispiel bei einem Token über 200 Zeichen).
- **Kein `Idempotency-Key`** an diesen Routen: ADR 0011 speichert die Antwort, und die enthielte das Token im Klartext. Ging die Antwort verloren, widerruft der Admin und stellt neu aus.

### Lebenszyklus

| Status (abgeleitet, nie gespeichert) | Bedingung, in dieser Reihenfolge geprüft |
|---|---|
| `used` | `used_at` gesetzt |
| `revoked` | `revoked_at` gesetzt |
| `expired` | `expires_at <= jetzt` |
| `pending` | sonst |

- **Ablauf, nie unbegrenzt**: Einladung `expiresInDays` ∈ {1, 7, 30}, Standard 7; Reset `expiresInHours` 1 bis 168, Standard 24.
- **Einmaligkeit durch einen atomaren Claim** mit allen Bedingungen im `WHERE` (Muster `claimUploadIntent`, bei dem der Ablauf aber nicht im `WHERE` steht):

  ```sql
  UPDATE account_links SET used_at = :now
  WHERE id = :id AND used_at IS NULL AND revoked_at IS NULL AND expires_at > :now
  RETURNING *
  ```

  Ein Link, der zwischen `lookup` und Annahme abläuft oder widerrufen wird, löst so nicht mehr ein; `expires_at = jetzt` gilt als abgelaufen.
- **Ein neuer Reset-Link widerruft offene Reset-Links desselben Kontos** in derselben Transaktion (höchstens einer offen). Deaktivieren des Kontos widerruft sie ebenfalls.
- **Widerruf** setzt `revoked_at`, ist idempotent wie `revokeApiToken` und lässt einen benutzten Link benutzt.
- **Aufräumen beim Ausstellen** (kein Job, Muster der Sessions): Jedes Ausstellen löscht Zeilen mit `expires_at` vor mehr als 30 Tagen. Wer wann was tat, steht im Audit-Log (ADR 0018), nicht in dieser Tabelle.

### Routen und `ROUTE_ACCESS`

Alle unter `/api/v1`. „Admin“ heißt `adminOnly`: Admin-Session oder Admin-Token, nie ein API-Token (ADR 0008); `no-token` und `public` wie in `scopes.ts`.

| Route | `ROUTE_ACCESS` | Wer | Zweck |
|---|---|---|---|
| `POST /invitations` | `no-token` | Admin | Einladung ausstellen. Body `{ note?, suggestedName?, expiresInDays?, memberships? }`; 201 `{ id, url, token, expiresAt, … }`; **409 `setup_required`, solange es keinen Menschen gibt** (sonst könnte die Annahme den ersten Menschen ohne Admin-Recht anlegen und `/setup` schlösse sich) |
| `GET /invitations` | `no-token` | Admin | Einladungen, neueste zuerst, mit `status`, Aussteller, Benutzer und Mitgliedschaften (mit Projektnamen); nie Token oder Hash |
| `POST /invitations/{id}/revoke` | `no-token` | Admin | widerrufen |
| `GET /accounts` | `no-token` | Admin | `{ items }`: alle Menschen, auch deaktivierte, nach Handle: `id, handle, name, isAdmin, disabledAt, createdAt, lastActiveAt` und `resetLink` (`{ expiresAt }` für einen offenen Reset-Link, sonst `null`; nie das Token) |
| `PATCH /accounts/{id}` | `no-token` | Admin | `{ name?, isAdmin? }`, mindestens ein Feld, `.strict()`: Ein `handle` oder `email` im Body ergibt 400; beide Felder in einer Transaktion (siehe „Verwaltung der Konten“) |
| `POST /accounts/{id}/disable`, `…/enable` | `no-token` | Admin | deaktivieren, aktivieren; idempotent (200) |
| `POST /accounts/{id}/password-reset` | `no-token` | Admin | Reset-Link ausstellen. Body `{ revokeTokens?, expiresInHours? }`, `.strict()`; 201 `{ id, url, token, expiresAt, revokedTokens }`; 409 `account_disabled` bei einem deaktivierten Konto |
| `PATCH /auth/me` | `no-token` | nur Session | `{ name }`, `.strict()`: eigener Name; Handle bleibt fest, `email` bleibt ungenutzt; das Admin-Token bekommt 403 `forbidden` (`userOnly` in `routes/auth.ts`, wie bei `POST /auth/password`) |
| `POST /account-links/lookup` | **`public`** | jeder | Body `{ token }`; 200 `{ kind, expiresAt, suggestedName?, invitedBy?, account? }`, sonst 404 |
| `POST /account-links/redeem` | **`public`** | jeder | Annahme (unten); setzt das Session-Cookie |

- `lookup` verbraucht nichts und prüft die Gültigkeit wie die Annahme (Status `pending`, bei `reset` Konto nicht deaktiviert). Es nennt bei `invite` den Namensvorschlag und den Aussteller (`invitedBy`: Handle und Name, `null` beim Admin-Token), bei `reset` das Konto (`account`: Handle und Name), **nie Projekte, Notiz oder Rolle**: Ein geleakter Link soll nichts über die Projekte verraten.
- `lastActiveAt` ist der jüngste Wert aus `sessions.last_seen_at` (höchstens stündlich geschrieben) und `api_tokens.last_used_at` (höchstens minütlich), `null` ohne Nutzung. Wer sich abgemeldet hat und kein Token benutzt, hat keine Sitzung mehr und erscheint als `null`.
- Die beiden öffentlichen Routen stehen in `ROUTE_ACCESS` als `public`; `PUBLIC_ROUTES` (`scopes.ts`) leitet sich daraus ab. Dazu kommen sie in die hartkodierte Liste von `access.test.ts` und in dessen Nachbarprobe (`POST /account-links/lookup/x`, `GET /account-links/redeem`, `PUT /account-links/lookup` brauchen eine Anmeldung). Alle anderen Routen dieses ADR sind Einträge der Tabelle; ohne Eintrag gilt Fail closed (ADR 0008, ADR 0016).
- **Die Origin-Prüfung gilt von selbst für beide öffentlichen POST-Routen:** `authenticate` prüft sie vor dem `isPublic`-Test (bei `POST /auth/login` ebenso). Ein POST mit Cookie oder `Origin`, aber nicht vom Origin von `KISTE_PUBLIC_URL`, ergibt 403 `forbidden`; ohne Cookie und ohne `Origin` (curl) wird er bearbeitet. Requests mit `Authorization`-Header sind von der Prüfung ausgenommen (ADR 0004), ein ungültiges Bearer-Token ergibt dort auch an öffentlichen Routen 401. Die Prüfung ist hier wichtig, weil die Annahme ein Cookie setzt: Ohne sie könnte eine fremde Seite einen Browser in das Konto des Angreifers einloggen (Login-CSRF, ADR 0004).

### Annahme (`redeem`), Reihenfolge: billig vor teuer

Body `{ token, password, handle?, name? }`; `handle` und `name` nur bei `invite`.

1. **Zod (400)**: `token` höchstens 200 Zeichen, `handle` als `Handle` (trim, lower, Muster, 32), `name` als `Name`, `password` als `NewPassword` (12 bis 1000 Zeichen).
2. **Token prüfen**: SHA-256, Zeile suchen, Status `pending`, bei `reset` zusätzlich Konto nicht deaktiviert. Sonst **404 `link_invalid`**, immer mit demselben Body. Noch kein Argon2. Fehlt bei `invite` `handle` oder `name`, oder steht bei `reset` eines davon im Body, folgt 422 `invalid`, erst jetzt.
3. **Handle prüfen** (nur `invite`): reserviert 422 `handle_reserved`, vergeben 409 `handle_taken`, beides **vor** dem Hashen.
4. **`await hash(password)`** außerhalb der Transaktion (wie `createFirstAdmin`).
5. **Transaktion** (`db.transaction` ist synchron): Bei `invite` darf `setupRequired` nicht mehr wahr sein (es muss schon einen Menschen geben), sonst 404 `link_invalid` (zweite Sicherung neben dem 409 von `POST /invitations`). Dann der Claim; kein Treffer heißt 404 `link_invalid` (ein Gleichzeitiger war schneller). `invite`: Handle erneut prüfen, `users`-Zeile (`kind human`, `isAdmin false`), Mitgliedschaften (`setMember`), `used_by`, Audit-Ereignisse. `reset`: Passwort-Hash setzen, **alle Sessions des Kontos löschen** (das Verhalten von `setPassword` ohne `keepSessionToken`; `setPassword` selbst ist `async` und hasht, kann also nicht in der synchronen Transaktion laufen), `used_by`, Audit (`reset.redeemed`, nicht `password.changed`). **Wirft etwas, rollt alles zurück, und der Link bleibt gültig:** Eine Handle-Kollision verbrennt die Einladung nicht.
6. **Route**: Hat der Request ein Session-Cookie, wird diese Session gelöscht (wie Logout). Neue Session, Cookie (`sessionCookie(publicUrl)`, wie beim Login), 201 mit `User` (`invite`) bzw. 200 (`reset`); bei `reset` setzt `guard.reset(handle)` den Fehlversuchs-Zähler zurück.

Zwei gleichzeitige Annahmen hashen beide, die zweite verliert im Claim: Eine synchrone Transaktion unterbricht der Event-Loop nicht, die Transaktionen laufen auf der einen SQLite-Verbindung (`better-sqlite3`) hintereinander, und der Claim braucht keine weitere Sperre. Der Parallelitätstest (zwei Annahmen mit `Promise.all`) steht vor der Umsetzung; wird er rot, ist der Claim anzupassen und dieses ADR zu korrigieren.

### Handle und Passwort (Regeln im Core, nicht nur in der Route)

- **Sperrliste `RESERVED_HANDLES`** im Core (`packages/core/src/index.ts`, browsertauglich wie `HANDLE_PATTERN`): `admin`, `root`, `system`, `kiste`, `me`, `all`, `everyone`, `here`, `channel`, `team`, `anonymous`. Gründe: `admin` ist die Anzeige für Aktionen mit dem Admin-Token (die CLI schreibt so, `commands/feedback.ts`), `root`, `system` und `kiste` sind verwechselbar, `me` und `anonymous` sind Platzhalter, und `all`, `everyone`, `here`, `channel`, `team` dürfen später nicht an einem Menschen hängen, wenn Gruppenerwähnungen kommen. `checkHandle` (heute privat in `db/users.ts`, künftig exportiert) prüft Muster (`HANDLE_PATTERN`), Länge (`HANDLE_MAX_LENGTH`, 32) und diese Liste für **jedes neue Konto**: Setup, Annahme, `POST /agents` (422 `handle_reserved`). Bestehende Handles bleiben unberührt: Ein per Insert angelegter Mensch mit Handle `admin` meldet sich weiter an. Das gilt auch für den Setup: `admin` als Handle des ersten Admins geht nicht mehr.
- **`assertHandleFree`** in der Transaktion für Setup, Annahme und Agenten (409 `handle_taken`); sie behebt nebenbei den 500 bei der Kollision Setup/Agent. Im Setup kommt sie nach `setupRequired`: Ein zweiter Setup nach Erfolg meldet weiter 409 `conflict` („bereits eingerichtet“), kein `handle_taken`. Der Fehlercode der Agenten-Anlage wechselt von `conflict` auf `handle_taken` (`DomainError.code` bleibt `conflict`, neu ist der `reason`; Status bleibt 409). Zeilen in `users` werden nie gelöscht, ein Handle bleibt für immer vergeben, auch bei Deaktivierung; der Handle ist unveränderlich (Erwähnungen, `?creator=`, CLI, MCP), auch für Menschen. Kein Mindestmaß: `@a` bleibt gültig.
- **Passwort**: `PASSWORD_MIN_LENGTH = 12` (vorher 8) und `PASSWORD_MAX_LENGTH = 1000` (der Wert steht heute nur in der Route) als Konstanten in `@kiste/core`, **keine Zusammensetzungsregeln und keine Sperrliste häufiger Passwörter**. Es gilt für neue Passwörter: Setup, Annahme (Einladung und Reset) und `POST /auth/password`. Das Login-Schema prüft keine Mindestlänge, ältere kürzere Passwörter gelten bis zur nächsten Änderung. Der Core prüft die Länge mit `checkNewPassword` in `createFirstAdmin`, `setPassword` und der Annahme (`invalid` mit zwei Gründen: `password_too_short` unter 12 und `password_too_long` über 1000 Zeichen; getrennt, damit die Meldung bei 1001 Zeichen nicht „zu kurz“ sagt); über HTTP kommt davor die Route mit Zod (`NewPassword`, 400 `validation_failed`, wie bisher), keiner der beiden Gründe erreicht einen HTTP-Aufrufer deshalb. Die Web-UI liest dieselbe Konstante.

### Passwort-Reset durch Admin

- `POST /accounts/{id}/password-reset` stellt für einen Menschen (nicht deaktiviert, sonst 409 `account_disabled`) einen Reset-Link aus; offene Reset-Links dieses Kontos werden widerrufen.
- **Schalter `revokeTokens`, Standard `false`**: Mit `true` werden beim Ausstellen **sofort** alle nicht widerrufenen persönlichen Tokens des Kontos widerrufen (`revoked_at`), nicht erst bei der Annahme; die Antwort nennt die Zahl (`revokedTokens`). Wirkt auf vorsignierte URLs mit (ADR 0009: Beim Einlösen gilt das Token des Ausstellers erneut). Standard aus, weil ein vergessenes Passwort die CLI und MCP-Anbindung nicht stoppen soll.
- Die Annahme beendet **alle Sessions des Kontos** und meldet den Einlösenden mit einer neuen an. Persönliche Tokens bleiben, soweit nicht per Schalter widerrufen.

### Verwaltung der Konten

- **Deaktivieren** (`setAgentDisabled` wird zu `setUserDisabled`, das Menschen und Agenten bedient; die Agenten-Routen übergeben `agent`, die Konten-Routen `human`, jede andere Art ist `not_found`) setzt `disabled_at`, **löscht alle Sessions** (ADR 0008 tat das nur bei Agenten; sonst gälten sie nach dem Aktivieren wieder) und widerruft bei Menschen offene Reset-Links des Kontos. Persönliche Tokens gelten während der Deaktivierung nicht, kommen aber bei Aktivierung zurück (wie bei Agenten, ADR 0008): Deaktivieren lässt sie nur ruhen und widerruft keines. Ausdrücklich widerrufen werden Tokens über `POST /tokens/{id}/revoke` (nur eigene, nur per Session; `revokeApiToken` sucht nach `userId`), bei Agenten über `POST /agents/{id}/tokens/{tokenId}/revoke` (Admin) und für die Tokens eines Menschen durch einen Admin über den Schalter `revokeTokens` am Reset-Link (siehe oben). Aktivieren setzt `disabled_at` zurück, sonst nichts. Doppeltes Deaktivieren oder Aktivieren ändert nichts. Autorenschaft bleibt sichtbar. Alles geschieht in **einer** Transaktion: Scheitert eine Prüfung (`self_change`, `last_admin`), bleiben Sessions, Reset-Links und Konto unverändert.
- **Gast-Links (ADR 0019):** Werden sie gebaut, widerruft `setUserDisabled` beim Deaktivieren eines Menschen in derselben Transaktion außerdem alle noch aktiven Gast-Links, die er angelegt hat (`revoked_at` gesetzt; die Zahl steht als `revokedShareLinks` in `user.disabled.details`, ADR 0018). Wer wieder aktiviert wird, stellt neu aus: Sonst brächte die Aktivierung öffentliche Zugänge zurück, die bis zu 90 Tage alt sind und die keine Gesamtliste zeigt. Die Erweiterung liefert das Issue, das `share_links` anlegt; ohne Gast-Links bleibt es bei dem, was dieses ADR sagt.
- **Letzter Admin**: Die Änderung geschieht in der Transaktion und wird danach gezählt: `kind = 'human' AND is_admin AND disabled_at IS NULL AND password_hash IS NOT NULL` muss mindestens ein Konto treffen, sonst 409 `last_admin` und die Transaktion rollt zurück. Gilt für `isAdmin: false` und Deaktivieren. Weil Transaktionen auf der einen Verbindung hintereinander laufen, sehen zwei gleichzeitige Änderungen nie beide den alten Stand.
- **Selbständerungssperre**: Niemand deaktiviert oder stuft sich selbst herab (409 `self_change`), auch wenn es weitere Admins gibt; sie kommt vor `last_admin`, ein einziger Admin sieht bei sich also `self_change`. Namensänderung und Beförderung des eigenen Kontos gehen. Das ist Politik, nicht Korrektheit: Die Zählung schützt vor dem Verlust, die Sperre vor dem Versehen. Wer abtreten will, bittet einen anderen Admin. Greifen kann sie nur dort, wo der handelnde Benutzer bekannt ist: `setUserDisabled` und `setUserAdmin` bekommen ihn als Parameter (`actingUser(actor).userId`, `auth.ts`) und vergleichen ihn mit dem Ziel. Das Admin-Token hat keinen Benutzer (`userId` ist `null`) und unterliegt nur der Zählung. Rechte eines herabgestuften Admins enden sofort: `isAdmin` kommt je Request frisch aus dem Join von `sessions` und `users` (`getSession`), es braucht keine Session-Invalidierung.
- `PATCH /accounts/{id}` ändert nur Name und `isAdmin`, beides **in einer Transaktion**: `renameUser` und `setUserAdmin` nehmen dafür eine Verbindung oder Transaktion (`Conn`, wie `revokeApiToken` und `setMember`) und laufen in einer gemeinsamen Transaktion, die eine Core-Funktion öffnet, nicht der Handler. Scheitert eine Prüfung (`self_change`, `last_admin`), bleibt auch der Name unverändert; sonst hätte ein `last_admin` nach dem Umbenennen eine Teiländerung stehen gelassen. Je geändertem Feld entsteht in derselben Transaktion eine Audit-Zeile (`user.renamed`, `user.admin_granted` oder `user.admin_revoked`, ADR 0018); scheitert eine Prüfung, gibt es keine. Die Namen sind nicht eindeutig; wo Urheberschaft zählt, zeigt die Web-UI den Handle neben dem Namen.

### Admin-Token als Rückfall

Das Admin-Token besteht `adminOnly` und ist damit der dokumentierte Weg zurück, wenn alle Admins ihr Passwort verloren haben: `GET /accounts`, dann `POST /accounts/{id}/password-reset` für einen Admin, den Link im Browser öffnen. Ist das Token selbst weg, genügt ein neues `KISTE_ADMIN_TOKEN` (`adminTokenHash` in `auth.ts`: es hat Vorrang vor dem gespeicherten Hash) und ein Neustart; kein Datenbankeingriff. Die README bekommt den Ablauf beim Absatz zur Einrichtung (#217; heute steht dort nur, dass der Setup das Admin-Token braucht). Das Token hat dafür Übernahmerechte für jedes Konto; die README soll mindestens 32 zufällige Zeichen empfehlen (`openssl rand -base64 32`, #217), das Mindestmaß der Konfiguration (`KISTE_ADMIN_TOKEN`, `config.ts`: 16) bleibt.

### Fehlversuchs-Guard

`createPasswordGuard` (`auth.ts`) liefert `{ check, reset }` statt einer Funktion und wird **einmal in `createApp`** gebaut und an `authRoutes` und die Link-Routen gegeben. `check(handle, password)` ist die bisherige Funktion unverändert: Login und `POST /auth/password` benutzen sie und teilen einen Zähler je Handle (Zählung vor der Prüfung, Erfolg setzt zurück). `reset(handle)` löscht den Zähler eines Handles und lässt andere unberührt; die Annahme eines Resets ruft es, damit ein durch Fremdversuche gesperrter Benutzer nach dem Admin-Reset nicht weiter wartet. Grenzen (10 Fehlversuche, 15 Minuten, im Speicher) bleiben (ADR 0004). Die Annahme selbst hat **keine Sperre**: Raten ist bei 256 Bit sinnlos, der teure Schritt (Argon2) läuft erst nach gültigem Token und freiem Handle, und der Server kennt keine IP (kein `Forwarded`, keine Proxy-Konfiguration). Das Admin-Token bekommt ebenfalls keine Sperre (siehe Konsequenzen).

### Fehlercodes

Als `DomainError` mit `reason` (`ApiError` kennt weder 404 noch 409); neue Codes bekommen Texte in beiden Sprachen unter `errors.*`, weil das generische `errors.conflict` der Web-UI „Kiste ist bereits eingerichtet“ sagt.

| Code | Status | Wann |
|---|---|---|
| `link_invalid` | 404 | `lookup`, `redeem`: unbekannt, benutzt, abgelaufen oder widerrufen, **ein** Body für alle vier |
| `handle_taken` | 409 | Handle vergeben (Setup, Annahme, `POST /agents`; `DomainError` `conflict` mit diesem `reason`) |
| `handle_reserved` | 422 | Handle auf der Sperrliste (`DomainError` `invalid` mit diesem `reason`) |
| `password_too_short` | 422 | Core (`DomainError` `invalid` mit diesem `reason`): Passwort unter 12 Zeichen; über HTTP fängt Zod es vorher mit 400 `validation_failed` ab |
| `password_too_long` | 422 | Core (`DomainError` `invalid` mit diesem `reason`): Passwort über 1000 Zeichen; über HTTP ebenso von Zod abgefangen |
| `setup_required` | 409 | `POST /invitations`, solange es keinen Menschen gibt |
| `account_disabled` | 409 | Reset-Link für ein deaktiviertes Konto |
| `last_admin` | 409 | die Änderung ließe keinen aktiven Admin übrig |
| `self_change` | 409 | Admin deaktiviert oder stuft sich selbst herab |

Unverändert: `admin_required` und `token_not_allowed` (403) für Nicht-Admins und API-Tokens, `locked` (429), `conflict` (409) für den zweiten Setup („Kiste ist bereits eingerichtet“), `invalid` (422) für einen fehlenden `handle` oder `name` bei der Annahme einer Einladung und für ein `handle` oder `name` bei einem Reset-Link.

### Audit-Log

Jede Schreibfunktion dieses ADR nimmt den optionalen `AuditContext` (ADR 0018) und schreibt ihr Ereignis in der Transaktion der Änderung; scheitert die Annahme (etwa an einer Handle-Kollision), gibt es auch keine Zeile. Vorgesehen: `invitation.created`, `invitation.revoked`, `invitation.redeemed` (zusammen mit `user.created` und je Mitgliedschaft `member.added`), `reset.issued` (mit der Zahl widerrufener Tokens), `reset.redeemed`, `user.disabled` und `user.enabled` (für Menschen und Agenten, `kind` in den Details; `user.disabled` nennt die Zahl der beendeten Sessions (`endedSessions`) und der widerrufenen Reset-Links (`revokedLinks`, nicht Gast-Links), mit Gast-Links dazu `revokedShareLinks`, und je widerrufenem Gast-Link folgt eine Zeile `share_link.revoked`), `user.admin_granted`, `user.admin_revoked`, `user.renamed` (bei `PATCH /accounts/{id}` je geändertem Feld, in der gemeinsamen Transaktion; `user.renamed` auch bei `PATCH /auth/me`), `password.changed` (nur `POST /auth/password`), `setup.completed`; `login.locked` schreibt der Guard. Namen und Umfang legt ADR 0018 fest. Das Token steht nie in einem Ereignis. Die Annahme eines Resets schreibt `reset.redeemed` mit der Zahl der beendeten Sessions und kein `password.changed`: eine Änderung, eine Zeile. Den Akteur der Annahme gibt es nicht vorab: Er ist das neue bzw. zurückgesetzte Konto selbst (`via = account_link`, `auth = session`); wer einen Reset-Link einlöste, belegt das Protokoll deshalb nicht.

## Begründung

- **Einladung statt Startpasswort:** Der Admin kennt nie ein Passwort; weniger Code als ein Konto mit Startpasswort, das ein Zwangswechsel-Flag bräuchte. Mehrfach nutzbare Teamlinks wären ein Recht, Konten zu erzeugen, das im Chatverlauf liegt.
- **Reset-Link statt Zwischenpasswort:** gleiche Maschine wie die Einladung, kein Passwort im Chat, kein Zwangswechsel.
- **Fragment und Body statt Pfad:** Der Request-Logger schreibt den Pfad; ein Token dort wäre in Log und Proxy-Log lesbar. Nebenbei verbrauchen Link-Vorschauen von Messengern nichts: Sie rufen die Seite ab, aber nur die Annahme verbraucht, und die braucht Formulareingaben. **Gast-Links (ADR 0019) tragen ihr Token dagegen im Pfad**, weil sie als `GET` ohne Skript funktionieren müssen und nur Ansicht gewähren; dieser Link erzeugt ein Konto.
- **Hash und 256 Bit:** wie API-Tokens und Sessions; wer die Datenbank liest, findet keinen nutzbaren Link.
- **Einheitliches 404:** Unbekannt, benutzt, abgelaufen und widerrufen unterscheidbar zu machen, wäre ein Orakel (Prinzip von ADR 0008). Der Preis: Die Seite kann „abgelaufen“ nicht von „schon benutzt“ trennen; sie nennt die möglichen Gründe und rät, einen neuen Link anzufordern.
- **Claim mit allen Bedingungen:** Ablauf und Widerruf im `WHERE` statt vorab, sonst löste ein zwischen Prüfung und Annahme widerrufener Link noch ein.
- **Handle bei der Annahme:** Der Eingeladene kennt seinen Namen am besten, und die Kollision verbrennt den Link nicht, weil Claim und Insert in einer Transaktion zurückrollen.
- **Kein Admin-Flag in Links:** Ein geleakter Link darf nie ein Admin-Konto erzeugen. Die Zusatzstufe „danach befördern“ kostet einen Klick.
- **Nur globale Admins laden ein:** Wortlaut von F-71. Projekt-Admins tragen nur Menschen ein, die `GET /users` ihnen zeigt (ADR 0016: Menschen aus gemeinsamen Projekten); neue Mitglieder trägt ein globaler Admin ein, mit der Einladung oder über `POST /projects/{project}/members`. Erweiterbar, wenn ein Anwendungsfall es braucht.
- **12 Zeichen:** Die Sperre erlaubt je Handle rund 960 Versuche am Tag (10 je 15 Minuten, 96 Fenster), und die aktiven Handles sind für jeden mit `read` auflistbar (`GET /users`; ADR 0016 schränkt das für Menschen auf gemeinsame Projekte ein, Agenten bleiben global sichtbar). Dafür sind 8 Zeichen aus Kleinbuchstaben zu schwach. 12 ist eine Untergrenze, kein Stärkemaß (`passwort1234` geht durch); eine Sperrliste häufiger Passwörter bräuchte eine Abhängigkeit oder Daten und lohnt für ein kleines Team nicht.
- **Billig vor teuer, keine Sperre an der Annahme:** Eine globale Sperre wäre ein Hebel, legitime Eingeladene auszusperren; eine IP-Sperre geht ohne IP nicht.
- **`revokeTokens` sofort und als Schalter:** Bei Missbrauchsverdacht soll der Widerruf nicht auf die Annahme warten; bei einem schlicht vergessenen Passwort soll er die CLI nicht stoppen.
- **Zählung in der Transaktion:** Nur dort überholt keine gleichzeitige Änderung die Zählung; eine Zählung davor wäre ein Wettlauf.
- **Sessions beim Deaktivieren immer löschen:** Sonst gälten sie bei der Aktivierung wieder, ein Wiederaufleben, das niemand erwartet. Persönliche Tokens kommen zurück, wie bei Agenten.
- **Gast-Links beim Deaktivieren endgültig widerrufen:** Wer einen Menschen wegen eines Lecks deaktiviert und später wieder aktiviert, brächte sonst öffentliche Zugänge zurück, die bis zu 90 Tage alt sind; es gibt keine Gesamtliste, in der man sie vorher fände. Das gilt nur, wenn die Gast-Links gebaut werden (ADR 0019, abtrennbar).

## Verworfen

- **Konto mit Startpasswort durch den Admin** (auch als Zusatz): der Admin kennt ein Passwort, und es bräuchte ein Zwangswechsel-Flag.
- **Zwischenpasswort beim Reset:** siehe oben.
- **Handle durch den Admin festlegen oder reservieren:** zweiter Namensraum, der Admin gewinnt nichts, was er braucht.
- **Admin-Flag in der Einladung:** siehe Begründung.
- **Mehrfach nutzbare Links** (Anzahl oder unbegrenzt): siehe Begründung.
- **Token im Pfad** (`GET /invitations/{token}` oder eine Seite `/einladung/<token>` mit dem Token als Pfadparameter der Route): Request-Log und jedes Proxy-Log.
- **Zwei Tabellen** (`invitations`, `password_resets`): doppelter Code für Hash, Claim, Ablauf, Widerruf und Liste.
- **Unterschiedliche Antworten je Zustand** (404/410/409): Orakel.
- **Einladen durch Projekt-Admins:** F-71 nennt globale Admins; Konten zu erzeugen ist Sache des Betriebs. Ein Projekt-Admin trägt Menschen ein, die er über `GET /users` sieht, nicht aber neue Konten oder Menschen aus fremden Projekten; die trägt ein globaler Admin ein. Der Preis: Wen ein Projekt-Admin nicht sieht, kann er nicht selbst hinzufügen. Das Eintragen per Handle für Unsichtbare wäre ein Handle-Orakel (ADR 0016: ein Mensch, den der Akteur nicht sieht, ergibt 404).
- **E-Mail-Versand:** P2 (F-71), und N-5 verlangt, dass es ohne externe Dienste geht; `users.email` bleibt ungenutzt, eine Adresse ohne Verwendung ist nur zusätzliche personenbezogene Information.
- **`Idempotency-Key` an den Link-Routen:** die gespeicherte Antwort enthielte das Token.
- **Gast-Links beim Deaktivieren nur ruhen lassen** (beim Aktivieren wieder gültig): siehe Begründung.
- **Löschen von Konten:** Zehn Spalten in neun Tabellen verweisen per Fremdschlüssel auf `users` (`ON DELETE no action` bei `foreign_keys = ON`); in M5 gibt es nur Deaktivieren (F-94 entscheidet über Löschen).
- **Handle nachträglich änderbar:** Erwähnungen stehen als Text in Kommentaren; ein neuer Handle bräuchte Umschreiben oder verwaiste Erwähnungen.
- **Reset widerruft Tokens immer oder nie:** siehe Begründung.
- **Passwort-Mindestlänge 8 beibehalten oder 10:** siehe Begründung; 10 wäre der Kompromiss, wenn 12 stört.
- **Sperre oder Rate-Limit an `redeem`:** siehe Begründung.

## Konsequenzen

- **Neu:** Tabelle `account_links` (Migration `account_links`, nächste freie Nummer: `drizzle-kit` vergibt sie beim Erzeugen, nach einem Rebase wird neu erzeugt, `_journal.json` nie von Hand), die Routen oben, die Fehlercodes oben (darunter `password_too_short` und `password_too_long`), `PASSWORD_MIN_LENGTH = 12`, `PASSWORD_MAX_LENGTH`, `RESERVED_HANDLES`, `checkNewPassword`, `assertHandleFree`, `getHuman`, `listAccounts`, `setUserDisabled`, `setUserAdmin`, `renameUser`, der Guard `{ check, reset }`. Zufallsgeheimnis und SHA-256 stehen mit den Links zum vierten Mal im Code (Sessions in `db/users.ts`, API-Tokens in `db/tokens.ts` dazu mit `timingSafeEqual`, das erzeugte Admin-Token in `auth.ts`); die Links legen dafür einen kleinen Helfer im Core an (`packages/core/src/secrets.ts`: `newSecret(prefix)`, `hashSecret`), den die Gast-Links (ADR 0019) mitnutzen; das Präfix darf leer sein, denn Gast-Links tragen keines. Bestehende Stellen bleiben unberührt.
- **Sichtbare Änderungen für Bestehendes:** Neue Passwörter brauchen 12 Zeichen (Setup, Ändern); `admin` und die anderen reservierten Handles gehen für neue Konten nicht mehr, auch nicht als erster Admin; die Kollision von Setup und Agent ergibt 409 `handle_taken` statt 500; die Agenten-Anlage meldet `handle_taken` statt `conflict` (Text im Agenten-Formular und Tests anpassen). Die Passwörter, mit denen die Tests Konten anlegen oder ändern, haben mindestens 12 Zeichen.
- **Web:** Wurzelroute `/einladung` wie `/login` (außerhalb von `_app`, ohne Pfadparameter); die Annahme, `login.tsx` und `setup.tsx` rufen `queryClient.clear()`, damit im selben Browser kein Cache des Vorgängers bleibt (heute leert nur Abmelden; `login.tsx` und `setup.tsx` gehören zu #172, die Annahme zu #202); ist schon jemand angemeldet, nennt die Seite, dass die Annahme das Konto wechselt. Verwaltungsbereich `/admin` mit Reitern (Benutzer unter `/admin/users`, Agenten; das Gate steht einmal im Layout, der Server prüft ohnehin), Einladungsdialog mit einmaliger Link-Anzeige nach dem Muster der Token-Anzeige, Konto-Seite `/account` für Name und Passwort (`/password` leitet dorthin um). Bei `KISTE_PUBLIC_URL` ohne HTTPS und nicht `localhost` warnt die Oberfläche beim Ausstellen: Das Cookie ist dann nicht `Secure`, und das Passwort ginge im Klartext; zeigt der Link auf `localhost`, warnt sie anders, dass andere ihn nicht erreichen. Maßgeblich ist die vom Server gelieferte `url`, nicht `window.location`. Generierte Dateien (`routeTree.gen.ts`, `openapi.json`, `schema.ts`) werden mit eingecheckt; der Handy-Audit `expectPhoneFit` gilt auch für die neuen Seiten.
- **Tests:** Core: nur der Hash in der Datenbank; Claim genau einmal bei zwei parallelen Aufrufen; Ablaufgrenze; Widerruf; Kollision rollt zurück und der Link bleibt gültig, auch bei einem Fehler nach dem Claim (Trigger auf `project_members`); ein Zähler um `hash` aus `@node-rs/argon2` (ungültige Eingaben rufen ihn nie auf, die gültige Annahme einmal); Sperrliste; Passwortlänge an den Grenzen (11 und 12, 1000 und 1001 Zeichen, je mit dem passenden Grund); Mitgliedschaften atomar; Zählung des letzten Admins und Selbständerung; `PATCH` mit Name und `isAdmin`, das an `self_change` oder `last_admin` scheitert, lässt auch den Namen unverändert und schreibt keine Zeile; Reset löscht alle Sessions (`setPassword` ohne `keepSessionToken` ist bisher nur mit `keep` getestet); Setup/Agent-Kollision ergibt 409 statt 500. Server: fremder Origin, Cookie ohne Origin und ohne beides an `lookup` und `redeem`; vier Zustände, ein Body; Logger-Spy; alte Session wird gelöscht; Admin-Routen mit Nicht-Admin (`admin_required`) und Token (`token_not_allowed`); `access.test.ts` (öffentliche Routen, Nachbarn, Sweep). E2E: `inviteMember` (#197) legt Menschen über die Einladung an und löst `createMember` ab (#198); `invite.spec.ts` (#202) öffnet den Link in einem anonymen zweiten Browserkontext.
- **Preis: Ein Admin kann jedes Konto übernehmen**, indem er einen Reset-Link ausstellt und selbst einlöst (so auch das Admin-Token). Das Audit-Log zeigt `reset.issued`, aber nicht, wer einlöste: Es gibt keine IP und keinen User-Agent. Admins sind vertraut; das gilt auch für ein Zwischenpasswort.
- **Lücke: Sessions leben bis zur Annahme.** Ein Reset-Link beendet fremde Sessions erst, wenn er eingelöst wird, `revokeTokens` betrifft nur Tokens. Bei Missbrauchsverdacht erst deaktivieren (beendet Sessions sofort und widerruft Gast-Links, soweit es sie gibt), dann aktivieren und sofort einen Link mit `revokeTokens` ausstellen; zwischen Aktivieren und Ausstellen gelten die Tokens kurz wieder. Falls das stört: `revokeTokens` auch an `enable`.
- **Lücke: Offene Einladungen eines deaktivierten Admins bleiben gültig**; sie gehören dem Betrieb, nicht dem Aussteller. Widerrufen geht einzeln.
- **Lücke: Das Admin-Token hat keine Sperre bei Fehlversuchen** (Bearer-Versuche werden nirgends gezählt), und mit Reset-Links übernimmt es jedes Konto. Eine Sperre unter einem festen Schlüssel sperrte ohne IP mit zehn Anfragen alle 15 Minuten jeden Unangemeldeten, auch das richtige Token und damit den Rückfall. Das Mindestmaß bleibt 16 Zeichen; das erzeugte Token hat 43; die README soll mindestens 32 empfehlen (#217).
- **Bekannter Preis der Sperre** (ADR 0004): Zehn Fehlversuche sperren einen bekannten Handle 15 Minuten; mit mehr Konten wird das wahrscheinlicher. Der Reset hebt die Sperre auf; sie bleibt im Speicher und ist nach einem Neustart leer.
- Ein Link ist nur einmal sichtbar und ohne Mailversand nur so zuverlässig wie der Kanal des Admins; Ablauf und Widerruf begrenzen den Schaden.
- Der Handle-Namensraum bleibt global: `handle_taken` verrät dem Inhaber eines gültigen Links, dass es einen Handle gibt, auch von Menschen aus fremden Projekten und von Deaktivierten (ADR 0016 begrenzt nur, wen `GET /users` zeigt).
- **Nicht geprüft:** ob viele parallele Annahmen oder Logins den libuv-Threadpool mit Argon2 (je 19 MiB) so belegen, dass andere asynchrone Arbeit stockt; ein kleiner Semaphor um `hash` und `verify` wäre die Gegenmaßnahme, falls es sich zeigt.
- **Dokumentation:** README (Rückfall mit dem Admin-Token, Länge des Tokens, Konten und Einladung; #217), `docs/requirements.md` (F-70, F-71), `docs/agents.md` (Agenten werden nicht eingeladen; #217).
