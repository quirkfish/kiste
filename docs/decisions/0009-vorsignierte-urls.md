# ADR 0009: Vorsignierte Upload- und Download-URLs

- Status: angenommen (Umsetzung #52; `url_used` mit Angaben seit #56); die Rechte des Ausstellers beim Einlösen (mit Rolle statt Projektzugriff) regelt [ADR 0016](0016-projektrollen-und-mitgliedschaft.md), das Protokoll von Downloads und Einlösungen [ADR 0018](0018-audit-log.md)
- Datum: 19.10.2026

## Kontext

F-61 verlangt, dass große Dateien über vorsignierte URLs bzw. Streaming übertragen werden, nicht über JSON oder Base64. Die MCP-Werkzeuge (#56) übertragen selbst keine Dateien, sie geben URLs zurück; der Agent lädt dann mit `curl` hoch oder herunter. `curl` kann kein tus, und das Token soll nicht in jedem Befehl, in der Shell-History oder in Proxy-Logs stehen.

Bis hierher gab es: `PUT /blobs` (bis 50 MB) und tus `/uploads`, beide mit Token, danach die Version als JSON mit den Blob-SHAs; Downloads über `GET …/files/{path}` und `GET /blobs/{sha256}`, ebenfalls mit Token. `authenticate` kannte öffentliche Routen nur als exakte Pfade. Später (F-91, M6) kommt ein S3-Backend mit eigenen vorsignierten URLs.

## Entscheidung

### Ablauf

```sh
# Absicht anlegen (Scope write): Ziel, Pfad der Datei, optional MIME, Notiz, Metadaten, Herkunft, Renditions
URL=$(curl -fsS -H "Authorization: Bearer $KISTE_TOKEN" -H "Content-Type: application/json" \
  -d '{"target":{"kind":"version","assetId":"…"},"path":"bild.png","mime":"image/png"}' \
  "$KISTE_URL/api/v1/upload-intents" | jq -r .url)
# Hochladen ohne Token; die Antwort ist die neue Version
curl -sS --fail-with-body -T bild.png "$URL"   # nicht -f: Es verschluckt den Body einer Fehlerantwort (url_used mit details)

# Download-URL (Scope read) für eine Datei oder Rendition einer Version, dann ohne Token laden
URL=$(curl -fsS -H "Authorization: Bearer $KISTE_TOKEN" -H "Content-Type: application/json" \
  -d '{"assetId":"…","version":1,"path":"bild.png"}' "$KISTE_URL/api/v1/download-urls" | jq -r .url)
curl -fsS -o bild.png "$URL"
```

- **`POST /api/v1/upload-intents`** (Scope `write`) legt eine Upload-Absicht an und antwortet `{ id, url, method: "PUT", expiresAt }`. Ziel (`target`) ist eine neue Version eines Assets (bei einem Kandidaten-Set ein Kandidat, wie bei `POST /assets/{id}/versions`), ein neues Asset in einem Projekt mit Name (optional Slug, Beschreibung, Typ) oder ein Kandidat eines Sets. Dazu `path` (Pfad der Datei in der Version), optional `mime`, `note`, `metadata`, `provenance` und `renditions` (schon hochgeladene Blobs).
- **`PUT /api/v1/upload-intents/{id}?sig=…`** ohne Anmeldung: Der Body ist die Datei. Das Einlösen legt an, was die Absicht beschreibt, mit Jobs (Metadaten, Thumbnails) wie die REST-Routen; die Antwort ist die neue Version, beim Ziel `candidate` der Kandidat.
- **`POST /api/v1/download-urls`** (Scope `read`) mit `{ assetId, version, path | rendition }` antwortet `{ url, method: "GET", expiresAt }`.
- **`GET /api/v1/downloads/{id}?sig=…`** ohne Anmeldung liefert die Datei über `serveBlob`: `Range`, `ETag`, CSP `sandbox`, `nosniff`, aktive Typen (HTML, SVG, …) als Anhang. Header wie bei den bestehenden Downloads: eine Datei mit ihrem Namen wie bei `GET …/files/{path}`, eine Rendition wie bei `GET /blobs/{sha256}`.
- Der Client (`@kiste/api`) hat dafür `createUploadIntent` und `createDownloadUrl`.

### Format

- **Upload:** `<KISTE_PUBLIC_URL>/api/v1/upload-intents/<id>?sig=<signatur>`; `id` ist die UUIDv7 der Zeile in `upload_intents`.
- **Download:** `<KISTE_PUBLIC_URL>/api/v1/downloads/<angaben>?sig=<signatur>`; `angaben` sind base64url-JSON mit Version, Pfad oder Rendition, Art, Benutzer und Token des Ausstellers und Ablaufzeit. Download-URLs haben keine Zeile in der Datenbank.
- **Signatur:** base64url von HMAC-SHA256 über `<zweck>\n<id>`, Zweck `upload` oder `download`: Die Signatur einer Upload-URL gilt nie für einen Download mit derselben ID. Die Prüfung vergleicht in konstanter Zeit die Zeichenkette, nicht die dekodierten Bytes, weil base64url nachsichtig dekodiert.
- **Signatur nur in der Query:** Das Request-Log schreibt den Pfad, nie die Query; keine Fehlermeldung nennt die Signatur (Test). Der Pfad ist kein Geheimnis.
- **Geheimnis:** 32 Zufallsbytes, beim ersten Start erzeugt, in `settings` (`presign_hmac_secret`). Anders als beim Admin-Token (nur der Hash) muss der Server es lesen können, um zu signieren. Wird die Zeile gelöscht, erzeugt der nächste Start ein neues; alle offenen URLs sind dann ungültig.

### Gültigkeit und Einmalnutzung

- **Upload-URLs gelten eine Stunde** ab dem Anlegen. Maßgeblich ist der Beginn des Uploads; ein Upload, der vorher beginnt, darf danach fertig werden. Die Route prüft das vor dem Lesen des Bodys, `fulfilUploadIntent` noch einmal in der Transaktion des Einlösens gegen die übergebene Startzeit: Auch ein anderer Aufrufer der Domänenlogik kann keine abgelaufene Absicht einlösen.
- **Einmal nutzbar:** `used_at` wird in derselben Transaktion gesetzt, in der die Version entsteht, mit `UPDATE … WHERE used_at IS NULL`. Von zwei Einlösungen gewinnt so genau eine; jede spätere bekommt 403 `url_used`, und zwar vor dem Lesen des Bodys.
- **`url_used` nennt, was entstand** (#56): In derselben Transaktion merkt sich die Absicht die angelegte Version bzw. den Kandidaten (`upload_intents.version_id`). Ein späterer `PUT` mit gültiger Signatur bekommt weiter 403 `url_used`, jetzt mit `error.details` = `{ kind: "version" | "candidate", versionId, assetId, ref, number }`, so wie es jetzt ist (nach einem Umzug die neue Referenz; bei einem Kandidaten ist `assetId` die Set-ID). Wer die Antwort auf seinen Upload verlor, wiederholt einfach den `PUT` und erfährt so, dass die Datei ankam und welche Version entstand (mit `curl` ohne `-f` oder mit `--fail-with-body`; `-f` allein zeigt nur den Status). `details` gibt es nur, solange der Aussteller das Projekt, in dem die Version jetzt liegt, noch beschreiben darf (dieselbe Prüfung wie beim Einlösen); sonst bleibt es bei `url_used` ohne Angaben, wie die URL dann auch sonst nichts mehr verrät. Absichten, die vor #56 eingelöst wurden, haben keine `version_id` und melden `url_used` ohne `details`.
- **Höchstens ein Upload je Absicht zur Zeit:** Bevor der Server den Body liest, belegt er die Absicht in einer Sperre im Prozess (ein `Set`, synchron geprüft und gesetzt, also atomar). Ein zweiter Upload an dieselbe URL, solange der erste läuft, bekommt 409 `upload_in_progress`, ohne dass ein Byte gelesen oder geschrieben wird. Endet der erste, ob mit Erfolg oder ohne, ist die Sperre wieder frei. Die Sperre begrenzt nur, was gleichzeitig geschrieben wird; dass eine URL einmal gilt, sichert weiter das `UPDATE`.
- **Ein gescheiterter Versuch verbraucht die URL nicht:** zu groß (413), falscher Hash (422), Abbruch, fehlende Rechte (403), Konflikt beim Anlegen (409). Der Agent kann es innerhalb der Stunde noch einmal versuchen; im Speicher bleibt davon nichts (siehe unten).
- **Download-URLs gelten 15 Minuten** und beliebig oft: `Range` und fortgesetzte Downloads brauchen mehrere Requests.
- Benutzte und abgelaufene Zeilen in `upload_intents` bleiben wie widerrufene Tokens; Aufräumen lohnt erst bei vielen.

### Rechteprüfung bei Nutzung

- **Aussteller** sind die Art der Anmeldung (`issuer_kind`: `admin`, `session` oder `token`, wie beim Akteur), der Benutzer (`issued_by`, leer beim Admin-Token) und das Token, mit dem er ausstellte (`token_id`, leer bei Session und Admin-Token); bei Downloads stehen alle drei in den signierten Angaben.
- **Fail closed:** Die Art ist ausdrücklich gespeichert, nicht aus leeren Feldern erschlossen. Passen Art, Benutzer und Token nicht zusammen (Admin mit Benutzer, Token ohne Token-ID, Session ohne Benutzer, unbekannte Art, ein Token eines anderen Benutzers), gilt der Aussteller nicht: 403 `issuer_not_authorized`. So wird aus einer später geleerten Spalte (etwa durch ein künftiges `ON DELETE SET NULL`) nie eine URL mit den Rechten des Admin-Tokens.
- **Beim Einlösen gelten die Rechte von dann** (ADR 0008): Aus dem Aussteller wird der Akteur, wie er jetzt dastünde (`issuerActor`, dieselben Regeln wie bei der Anmeldung): Token nicht widerrufen und nicht abgelaufen, Benutzer nicht deaktiviert. Dann braucht er den Scope der Übertragung (`write` bzw. `read`) und Zugriff auf das Projekt, in dem das Ziel jetzt liegt (`mayAccessProject`; ein Asset kann umgezogen sein). Sonst 403 `issuer_not_authorized`, ebenso, wenn sich das Projekt des Ziels nicht ermitteln lässt.
- Beim Upload wird das vor dem Lesen des Bodys geprüft (ein 4-GiB-Upload soll nicht umsonst laufen) und noch einmal in der Transaktion des Einlösens.
- **Über eine Session ausgestellt** zählt der Benutzer, nicht die Session: Abmelden macht die URL nicht ungültig, ihre Laufzeit ist kurz. **Über das Admin-Token ausgestellt** gilt sie bis zum Ablauf, auch wenn `KISTE_ADMIN_TOKEN` inzwischen ein anderes ist.
- **Beim Ausstellen** gelten die Regeln der REST-Routen: Ein unbekanntes oder fremdes Ziel ergibt 404 mit derselben Meldung („Asset/Projekt/Kandidaten-Set nicht gefunden“). Pfad und Renditions werden schon hier geprüft, damit ein Fehler nicht erst nach dem Upload auffällt.

### Öffentliche Routen

- `PUT /upload-intents/{id}` und `GET /downloads/{id}` stehen als `public` in der Scope-Tabelle. `authenticate` vergleicht öffentliche Routen jetzt mit der Route, die den Request beantwortet (`endpointKey`, wie `authorize`), statt mit dem exakten Pfad. So ist genau diese Route öffentlich, mit ihrer Methode und einem Pfadsegment; `POST /upload-intents/x` oder `GET /downloads/x/y` brauchen weiter eine Anmeldung (Test). `HEAD` folgt `GET`.
- Die CSRF-Prüfung bleibt: Ein `PUT` mit Session-Cookie oder `Origin`, aber nicht vom eigenen Origin, wird abgelehnt. Ein mitgeschicktes ungültiges Bearer-Token ergibt wie überall 401. Wer den Request stellt, spielt sonst keine Rolle: Es zählen nur Signatur und Aussteller.

### Größenlimit und Streaming

- Der Body wird gestreamt in eine temporäre Datei des BlobStores geschrieben (`BlobStore.stage`), der SHA-256 beim Schreiben berechnet, nichts im Speicher gepuffert.
- **In den Speicher kommt die Datei erst, wenn alles andere geklappt hat:** Ihr `commit` (Umbenennen nach `ab/cd/<sha256>`, synchron) ist der letzte Schritt der Transaktion, die die Absicht einlöst, die Rechte erneut prüft, den Blob registriert und die Version anlegt. Scheitert etwas davor, auch die Prüfung von `X-Content-SHA256`, wird nur die temporäre Datei verworfen. Scheitert das Umbenennen, gibt es keine Version. Eine Version ohne Datei entsteht so nie; eine Datei ohne Zeile in `blobs` nur, wenn der Prozess genau zwischen Umbenennen und Commit abstürzt oder der Commit selbst scheitert (die Garbage Collection, F-94, räumt sie auf).
- Löschen statt Zurückhalten ginge nicht sicher: Gleiche Inhalte teilen sich einen Blob, und ein anderer Upload desselben Inhalts (`PUT /blobs`, tus, ein Thumbnail) kann die Datei schon gefunden, aber noch nicht registriert haben.
- **Limit `KISTE_MAX_UPLOAD_BYTES`** (Standard 4 GiB): Eine größere `Content-Length` ergibt 413, ohne dass der Body gelesen wird. Ohne `Content-Length` zählt der Server mit und bricht beim Überschreiten ab; die Teildatei in `blobs/.tmp` wird gelöscht.
- Das JSON-Limit (2 MB) gilt hier nicht, ebenso wenig bei `PUT /blobs`: Eine Datei mit `Content-Type: application/json` ist kein JSON-Body. Diese Routen stehen in `RAW_BODY_ROUTES` neben der Scope-Tabelle; ein Test prüft, dass es sie gibt.
- **MIME:** `mime` der Absicht, sonst `Content-Type` des Uploads, sonst `application/octet-stream`. `curl -T` schickt keinen `Content-Type`, deshalb gehört `mime` in die Absicht.
- **`X-Content-SHA256`** (optional, hex): Weicht der Inhalt ab, 422 `sha256_mismatch`; die Datei kommt nicht in den Speicher.

### Eine Funktion für das Anlegen

`createVersions` (`packages/core/src/versions.ts`) legt eine Version, ein Asset mit erster Version oder Kandidaten an und reiht ihre Jobs ein, in einer Transaktion. `POST /assets/{id}/versions`, `POST /assets` mit Version, `POST /candidate-sets/{id}/candidates` und das Einlösen einer Absicht (`fulfilUploadIntent`) nutzen sie; die MCP-Werkzeuge (#56) über diese Routen (ADR 0008, Abschnitt MCP).

### Später: S3 (F-91)

Mit einem S3-Backend kann `POST /download-urls` direkt eine vorsignierte GET-URL des Buckets liefern; Route und Client bleiben. S3 prüft dann nur Signatur und Ablauf, die Rechte des Ausstellers nicht mehr bei jedem Abruf; die Laufzeit muss dafür kurz bleiben. Für Uploads bleibt die Absicht (Ziel, Aussteller, Einmalnutzung) in Kiste: Entweder streamt der Server weiter in den Bucket, oder der Agent lädt per vorsigniertem S3-PUT an einen temporären Schlüssel und das Einlösen folgt danach (Abschluss-Aufruf oder Bucket-Ereignis). Ein synchrones `commit` in der Transaktion gibt es bei S3 nicht mehr (Kopieren im Bucket ist ein Netzwerkaufruf); das Zurückhalten der Datei bis zum Erfolg braucht dann eine andere Reihenfolge. Das entscheidet ein eigenes ADR mit M6.

## Begründung

- **HMAC mit einem Server-Geheimnis** statt eines zufälligen Geheimnisses je Zeile: Download-URLs brauchen so keine Zeile in der Datenbank, also keine Schreiblast je Abruf (N-2) und nichts aufzuräumen; Upload- und Download-URLs prüft dieselbe Funktion, nach dem Muster der S3-URLs.
- **Ablauf der Upload-URL nur in der Zeile:** Die Zeile braucht es für die Einmalnutzung ohnehin; die URL bleibt kurz.
- **Einlösen am Ende statt Verbrauch am Anfang:** Nur ein erfolgreicher Upload zählt; ein abgebrochener kostet keine neue URL, und das atomare `UPDATE` in der Transaktion des Anlegens entscheidet, falls doch zwei bis dorthin kommen.
- **Datei erst mit der Version in den Speicher:** Wer nur die URL hat, kann mit gescheiterten Versuchen (falscher Hash, Wettlauf, widerrufener Aussteller) keine Dateien im Speicher anhäufen; jeder Versuch belegt höchstens bis zu seinem Ende eine temporäre Datei, und je URL läuft nur einer.
- **Sperre im Prozess statt in der Datenbank:** Kiste läuft als ein Prozess (N-2), wie schon die Sperre der Passwortprüfung und die tus-Uploads. Eine Sperre in der Datenbank (`uploading_until`) bräuchte eine Laufzeit, die zur längsten Upload-Dauer passt, und bliebe nach einem Absturz bis dahin stehen; die im Prozess ist nach einem Neustart leer.
- **Rechte bei Nutzung:** Ein widerrufenes Token, ein deaktivierter Agent oder ein entzogenes Projekt wirken sofort, auch auf schon ausgestellte URLs.

## Verworfen

- **Token in der Query** (`?token=…`): landet in Shell-History und Logs und hätte die vollen Rechte des Tokens statt einer Datei.
- **Signatur im Pfad:** stünde im Request-Log.
- **Download-URLs als Zeilen in der Datenbank:** eine Schreibanweisung je ausgestellter URL und Aufräumen, ohne Gewinn; Einmalnutzung brauchen Downloads nicht.
- **Verbrauch beim Beginn des Uploads:** Jeder Abbruch bräuchte eine neue Absicht, und ein Fehler nach dem Verbrauch müsste ihn zurücknehmen.
- **Datei sofort ablegen und bei einem Fehler löschen:** nicht sicher bei geteilten Blobs (siehe Größenlimit und Streaming).
- **Fortsetzbare vorsignierte Uploads:** nicht nötig für F-61; dafür bleibt tus.

## Konsequenzen

- Neu: Tabelle `upload_intents` (mit #56 auch `version_id`), Einstellung `presign_hmac_secret`, Konfiguration `KISTE_MAX_UPLOAD_BYTES`, Fehlercodes `invalid_signature`, `url_expired`, `url_used`, `issuer_not_authorized` (403), `upload_in_progress` (409), `too_large` (413 auch hier) und `sha256_mismatch` (422); `BlobStore.stage` neben `put`.
- **`KISTE_PUBLIC_URL` muss stimmen**, sonst zeigen die URLs ins Leere.
- Wer eine URL hat, kann sie nutzen: Sie ist bis zum Ablauf ein Geheimnis wie ein Token, nur für eine Datei.
- Das Request-Log enthält die IDs, bei Downloads also Version, Pfad, Benutzer- und Token-ID in base64url, aber nie eine Signatur.
- Node beendet einen Request, der länger als `requestTimeout` dauert (Standard 5 Minuten). Ein Upload über eine vorsignierte URL muss also in dieser Zeit durchlaufen (4 GiB brauchen im Gigabit-LAN rund 35 Sekunden); über langsame Leitungen bleibt tus.
- Neue öffentliche Routen mit Pfadparametern gehen jetzt; jede muss ihre Berechtigung selbst prüfen wie diese beiden.
- Laufen mehrere Server-Prozesse (nicht vorgesehen, N-2), gilt die Upload-Sperre nur je Prozess: Die Einmalnutzung bleibt sicher, gleichzeitige Uploads an dieselbe URL schrieben aber wieder je eine temporäre Datei.

## Nachtrag (M5): Ziel `blob`

Mit #182 kennt eine Upload-Absicht ein viertes Ziel, `{ "kind": "blob" }`: Die Datei wird nur ein Blob, ohne Version und ohne Projekt.

- **Zweck:** Renditions für Agenten, die nur MCP und `curl` haben, keinen Token in der Shell (z. B. die `preview-glb` zu einer `.blend`, #107). Der Weg ist hash-first wie bei `kiste push --rendition`: erst die Rendition als Blob (MCP-Werkzeug `upload_rendition`), dann die Version oder der Kandidat mit `renditions: [{ kind, sha256 }]`. Die Antwort des `PUT` nennt `{ sha256, size, mime }`. Die Prüfung auf vorhandene Blobs beim Anlegen einer Absicht bleibt: Ein unbekannter SHA-256 fällt auf, bevor die Hauptdatei gesendet wird. `path` nennt beim Ziel `blob` nur die Datei; `note`, `metadata`, `provenance` und `renditions` sind 422 `invalid`.
- **Berechtigung nach der Boden-Regel statt nach einem Projekt (ADR 0016):** Ein Blob hat kein Projekt. Ausstellen und Einlösen verlangen wie `PUT /blobs` und tus den Scope `write` und die Rolle Bearbeiter in irgendeinem erreichbaren Projekt (`canAnywhere`), beim Einlösen für den Aussteller von dann. Ein 404 gibt es für dieses Ziel nicht. Für die drei anderen Ziele bleibt es bei der Prüfung im Projekt des Ziels, und ein Ziel, dessen Projekt sich nicht ermitteln lässt, bleibt fail closed.
- **Kein `details` bei `url_used`:** Es gibt kein angelegtes Objekt, das die Absicht sich merken könnte (keine Migration). Der Agent kennt den SHA-256 seiner Datei und kann ihn mit `GET /blobs/{sha256}` prüfen.
- **Keine Zeile im Audit-Log (ADR 0018):** wie bei `PUT /blobs`. Die Version und der Kandidat protokollieren ihre Datei, nicht der Blob.
- **Verwaiste Blobs:** Ein Blob, den keine Version nennt, bleibt bis zu einer Garbage Collection liegen (F-94, noch nicht vorhanden); `PUT /blobs` und tus haben dasselbe Verhalten schon.
