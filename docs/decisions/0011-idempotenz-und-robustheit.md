# ADR 0011: Idempotenz anlegender Anfragen, Robustheit von Uploads und Jobs

- Status: angenommen (Umsetzung #77); die Rollenprüfung bei einer Wiederholung regelt [ADR 0016](0016-projektrollen-und-mitgliedschaft.md), das Audit-Log bei Wiederholungen [ADR 0018](0018-audit-log.md)
- Datum: 19.10.2026

## Kontext

Agenten laden in großer Zahl hoch, oft über wacklige Verbindungen. Geht die Antwort auf `POST /assets` verloren, nachdem der Server angelegt hat, legt die Wiederholung ein zweites Asset an (`anker-2`), bei `POST /assets/{id}/versions` eine zweite Version. Der Client kann das nicht unterscheiden: Ohne Antwort weiß er nicht, ob der Server die Anfrage bekam.

Dazu kamen Lücken an anderer Stelle: Der Upload-Client wiederholte fest dreimal (rund 7 s) und warf Netzwerkfehler als rohen `TypeError`, Protokollfehler als `Error`. Abgelaufene Sperren der Job-Queue wurden ohne Blick auf `maxAttempts` neu vergeben, auch beim Start (`releaseRunningJobs`); ein Bild, an dem sharp hängt oder das den Prozess abstürzen lässt, hielt die Warteschlange so beliebig lange auf. Der Thumbnail-Job hatte kein Zeitlimit. Warnungen der Metadaten-Extraktion und Job-Fehler waren deutsche Sätze und erschienen so in der englischen Oberfläche. Die Web-UI fragte die Renditions einer Version ohne Obergrenze alle 3 s ab.

## Entscheidung

### `Idempotency-Key`

- **Header `Idempotency-Key`** (optional) an den Routen, die etwas anlegen: `POST /assets`, `POST /assets/{id}/versions`, `POST /projects/{project}/candidate-sets`, `POST /candidate-sets/{id}/candidates`, `POST /candidate-sets/{id}/promote` und `POST /upload-intents` (ADR 0009). Das Anlegen eines Sets kam mit #55 dazu: Ohne Schlüssel legte die Wiederholung nach einer verlorenen Antwort ein zweites, leeres Set (`lauf-2`) an. Der Wert: 1 bis 255 sichtbare ASCII-Zeichen ohne Leerzeichen, sonst 400 `invalid_idempotency_key`; üblich ist eine zufällige Kennung je Vorgang.
- **Gleicher Schlüssel, gleicher Akteur, gleiche Route, gleiche Anfrage** ergibt die gespeicherte Antwort der ersten (Status und Body) statt einer neuen Anlage, mit dem Header `Idempotent-Replayed: true`.
- **Akteur** ist das Admin-Token (`admin`), der Benutzer einer Session (`user:<id>`) oder ein API-Token als Benutzer **und** Token (`token:<Benutzer>:<Token>`). Ein anderes Token desselben Agenten ist ein anderer Akteur: Es sieht die Antworten des ersten nie, derselbe Schlüssel ist dort ein eigener Vorgang. Zwei Sessions desselben Menschen teilen sich die Schlüssel.
- **Je Route ein Namensraum**: Schlüssel ist (Akteur, Route, Schlüssel), Route wie in der Scope-Tabelle (`POST /api/v1/assets/:id/versions`).
- **Fingerabdruck**: SHA-256 über Methode, Pfad samt Query und Body, so wie sie kamen (eine Wiederholung schickt dieselben Bytes). Derselbe Schlüssel mit anderem Pfad (etwa einem anderen Asset) oder anderem Body ergibt 422 `idempotency_key_reused`, nichts wird angelegt.
- **Gleichzeitig**: Die Middleware belegt den Schlüssel in einer Transaktion (Zeile ohne Antwort), bevor sie den Body liest. Eine zweite Anfrage mit demselben Schlüssel, solange die erste läuft, bekommt 409 `idempotency_in_progress`; der Client wiederholt später. Von zwei gleichzeitigen belegt so genau eine, und nur sie legt an. Mit `Content-Length` (jeder Browser, `fetch`, `curl`) gilt das auch, während der Body der ersten noch unterwegs ist; ohne liest das JSON-Limit den Body schon vorher.
- **Nur Erfolg wird gespeichert** (2xx). Nach einem Fehler der Route (4xx, 5xx vor dem Commit, Abbruch beim Lesen des Bodys) ist der Schlüssel wieder frei; ein Versuch nach dem Beheben legt an.
- **Nach einer erfolgreichen Antwort wird der Schlüssel nie freigegeben**, auch wenn danach das Speichern der Antwort scheitert (der Client bekommt dann 500): Was die Route anlegte, gibt es schon. Eine Wiederholung bekommt 409, bis die Belegung verfällt. **Restrisiko:** Scheitert genau dieses Speichern oder stürzt der Prozess zwischen dem Commit der Route und ihm ab, gibt es für die Dauer der Belegung (10 Minuten) 409; danach kann eine Wiederholung ein zweites Mal anlegen.
- **Ablauf**: Antworten gelten 24 Stunden ab der Antwort. Eine Belegung ohne Antwort (der Prozess stürzte mitten in der Anfrage ab) verfällt nach 10 Minuten. Länger läuft keine Anfrage: Node bricht eine Anfrage ab, deren Body nach 5 Minuten (`requestTimeout`) nicht da ist, und die Routen arbeiten danach synchron in einer Transaktion. Abschluss und Freigabe gelten nur für die eigene Belegung (`claim`), so überschreibt eine verspätete Anfrage nie die Antwort einer neueren.
- **Aufräumen beim Schreiben**: Jedes Belegen löscht zuerst abgelaufene Zeilen (Index auf `expires_at`). Kein eigener Timer, kein Job.
- **Reihenfolge**: Die Middleware hängt an den Routen (`createRoute({ middleware })`), läuft also nach `authenticate` und `authorize` und vor der Validierung. Auch eine Wiederholung braucht eine gültige Anmeldung, den Scope und, bei der Pfadregel, das Projekt; ein widerrufenes Token bekommt 401, kein gespeichertes Asset. **Prüfungen im Handler laufen bei einer Wiederholung nicht:** das Projekt aus dem Body bei `POST /assets`, das Ziel-Asset beim Übernehmen (`POST /candidate-sets/{id}/promote`) und das Projekt des Ziels bei `POST /upload-intents`. Wer einem Token ein Projekt entzieht, nachdem es dort anlegte, lässt es die Antwort noch 24 Stunden wiedersehen. Ausnutzen lässt sich das nicht: Es bekommt nur seine eigene, frühere Antwort, die es schon kannte, es entsteht nichts Neues, und eine wiedergegebene Upload-URL prüft beim `PUT` die Rechte des Ausstellers erneut (ADR 0009), lädt also nach dem Entzug nichts mehr hoch.
- **Tabelle `idempotency_keys`**: `actor`, `route`, `key` (Primärschlüssel), `claim`, `fingerprint`, `response_status`, `response_body` (JSON), `expires_at`, `created_at`. Die Logik liegt in `packages/core/src/db/idempotency.ts`, die HTTP-Seite in `apps/server/src/idempotency.ts`.

### Upload-Absichten ohne Signatur in der Datenbank

- Für `POST /upload-intents` speichert die Middleware nur die ID der Absicht, nie die URL mit Signatur. Eine Wiederholung leitet die Antwort aus der gespeicherten Absicht neu ab (`id`, `url` mit frischer Signatur, `method`, `expiresAt`); die Signatur hängt nur an Geheimnis und ID (ADR 0009) und ist dieselbe. Wer die Datenbank liest, findet so keine nutzbare Upload-URL.
- **Abgelaufen oder weg:** Ist die Absicht unbenutzt abgelaufen oder gibt es sie nicht mehr, ergibt die Wiederholung 410 `intent_expired` statt einer URL, die nicht mehr geht; der Client legt mit einem neuen Schlüssel eine neue an. Eine benutzte Absicht gibt dieselbe URL zurück: Ihr `PUT` meldet `url_used`, der Client erfährt so, dass die Datei ankam, und aus `error.details`, welche Version entstand (#56).
- **Antwort auf den `PUT` verloren.** Die URL bleibt einmal nutzbar (ADR 0009). Kam der Upload an, aber nicht die Antwort, ergibt ein zweiter `PUT` 403 `url_used`; seit #56 nennt `error.details` die entstandene Version bzw. den Kandidaten (`{ kind, versionId, assetId, ref, number }`, ADR 0009). Eine Wiederholung von `POST /upload-intents` mit demselben Schlüssel liefert dieselbe, schon benutzte URL, ihr `PUT` also dieselbe Auskunft. Die Beschreibungen der MCP-Werkzeuge `upload_version` und `add_candidates` erklären das.

### Clients

- **`@kiste/api`**: `uploadVersion` und `createUploadIntent` schicken den Schlüssel automatisch, je Aufruf ein neuer (`newIdempotencyKey`: 128 Zufallsbits als Hex aus `crypto.getRandomValues`, weil Browser `randomUUID` nur in sicheren Kontexten haben und Kiste im LAN auch über `http://` läuft). Wer einen Vorgang über Aufrufe hinweg wiederholt (ein neuer Lauf von `kiste upload` nach einem Fehler, #54), gibt `idempotencyKey` mit.
- **Web-UI**: Jeder Upload in der Leiste hat einen Schlüssel, der über Wiederholungen gleich bleibt („Erneut versuchen“ und das Fortsetzen nach `online`); ein neuer Upload derselben Datei bekommt einen neuen.

### Fehlerarten und Wiederholen im Upload-Client

- Die Hilfen (`uploadBlob`, `uploadVersion`, `createUploadIntent`, `createDownloadUrl`, Downloads) werfen drei unterscheidbare Fehlerarten, per `instanceof` oder `kind`: `KisteApiError` (`http`, Antwort mit Fehlerstatus, `status` und `code`), `KisteNetworkError` (`network`, keine Antwort, der Fehler von `fetch` in `cause`) und `KisteProtocolError` (`protocol`, eine Antwort, die nicht passt: kein JSON, ungültiger Upload-Offset, kein Fortschritt, fehlender Hash, Location außerhalb der API). Ein Abbruch bleibt der Grund des Signals. `api` (openapi-fetch) bleibt unverändert: Fehler im Ergebnis, `unwrap` macht daraus `KisteApiError`.
- **Wiederholt** wird, was sich beim Wiederholen ändern kann (`isTransient`): Netzwerk- und Protokollfehler, 502, 503, 504 und 409 `idempotency_in_progress`. Ausgenommen ist eine Upload-Location außerhalb der API (`KisteProtocolError` mit `transient: false`): Jeder Versuch legte nur einen weiteren tus-Upload an, und die Web-UI setzt einen solchen Upload auch nicht von selbst fort. Andere Fehler, auch die Frist eines eigenen `fetch` (CLI), gehen sofort an den Aufrufer. Wiederholt werden die tus-Abschnitte (wie bisher, per HEAD fortgesetzt), jetzt auch `PUT /blobs` (gleicher Inhalt, derselbe Blob) und das Anlegen in `uploadVersion` und `createUploadIntent` (mit Schlüssel).
- **Budget einstellbar**: `retries` (Standard 3 je Schritt) und `retryDelayMs` (Standard 1 s, verdoppelt sich, höchstens 30 s). Die Web-UI nimmt 6 Wiederholungen (rund eine Minute), damit ein Neustart des Servers einen Upload nicht scheitern lässt.
- **Web-UI setzt fort**: Meldet der Browser `online`, versucht die Leiste die Uploads erneut, die an der Verbindung oder einer vorübergehenden Antwort scheiterten; abgelehnte (4xx, 500) und unlesbare Dateien bleiben stehen. Nach einem Protokollfehler vergisst sie den tus-Stand der Datei, der nächste Versuch beginnt von vorn (sonst führte das Fortsetzen etwa bei fehlendem Hash wieder dorthin).
- Die CLI (ADR 0010) bildet die drei Arten mit `describeFailure` auf ihre Fehler ab (`server`, `network`, `unauthorized` …), ohne Meldungen der Hilfen auszugeben, die Werte aus der Antwort zitieren können.

### Jobs

- **`maxAttempts` gilt immer**: Läuft die Sperre eines laufenden Jobs ab und hat er keine Versuche mehr, ist er gescheitert (`job_interrupted`) statt noch einmal vergeben zu werden; ebenso beim Start in `releaseRunningJobs`. Ein Job, der den Prozess zum Absturz bringt, lässt ihn so höchstens `maxAttempts`-mal abstürzen. `claimJob` schreibt dafür nur, wenn es einen solchen Job gibt: Ein Durchlauf ohne Arbeit (jede Sekunde) bleibt ein Lesen.
- **Zeitlimit je Job**: Standard 5 Minuten, Thumbnails 2 Minuten (`VERSION_JOB_TIME_LIMITS`). Danach ist der Job endgültig gescheitert (`job_timeout`, ohne Wiederholen: dasselbe Bild hinge wieder), und der Worker macht mit dem nächsten weiter. Ein Handler lässt sich nicht abbrechen; der Worker löst sein `signal` aus, danach schreiben `createThumbnails` und `applyAutoMetadata` nichts mehr, und jeder sharp-Durchlauf der Thumbnails hat dasselbe Limit (`timeout`), damit er keinen Thread ewig belegt. Jedes Limit muss kürzer sein als die Sperre (`leaseMs`, 10 Minuten), sonst übernähme ein anderer Durchlauf einen Job, der noch läuft; `createWorker` prüft das.
- Endgültig, ohne Wiederholen, scheitert auch, was ein neuer Versuch nicht ändert: ein Bild über 100 MB (`image_too_large`), ein unbekannter Job-Typ (`unknown_job_type`). Jeder andere Fehler (`job_failed`) wird wie bisher bis `maxAttempts` wiederholt.
- **In einer Transaktion**: Wer Versionen anlegt, reiht ihre Jobs in derselben Transaktion ein (`createVersions`, ADR 0009, auch für viele Kandidaten auf einmal); jetzt auch das Übernehmen (`promote` in `packages/core/src/versions.ts`) und das Neu-Erzeugen der Renditions.

### Hinweise und Fehler als Codes

- Warnungen der Metadaten (`metadata.auto.warnings`) und Fehler der Jobs sind **Codes mit Parametern** statt Sätzen: `{ code, params? }` (`Notice`), Parameter sind Werte (`maxMb`, `seconds`, `type`, die Meldung einer Bibliothek als `detail`). Kistes eigene Fehler (`DomainError`, deutsche Sätze) stehen nie als Satz in `detail`, nur mit ihrem Code (`errorDetail`); eine fehlende Datei im Speicher hat einen eigenen Code (`blob_missing`). Hinweise und Job-Fehler teilen sich die Texte, ein Code darf in beiden Listen stehen. Die Codes stehen in `@kiste/core` (`METADATA_WARNING_CODES`, `JOB_ERROR_CODES`); ein neuer Code (etwa aus #71) kommt dorthin und mit Texten nach `notices.<code>` in beide Sprachdateien der Web-UI, ein Test prüft, dass es sie gibt.
- Jobs speichern den Code in `jobs.error_code` und `jobs.error_params`; `jobs.error` bleibt die technische Meldung für Logs. `RenditionList.error` ist ein `Notice`, bei Zeilen von vor den Codes deren Text.
- **Alte Daten**: Die Web-UI erkennt die deutschen Sätze, die der Server früher speicherte, und zeigt sie als Codes in der Sprache der Oberfläche; jeder andere Text (etwa eine Meldung von sharp) bleibt, wie er ist. Die Daten selbst bleiben unverändert.

### Web: Renditions abfragen

- Solange die Erzeugung läuft, fragt die Web-UI mit Backoff nach: ein Viertel der bisherigen Wartezeit, mindestens 2 s, höchstens 30 s, nach 15 Minuten gar nicht mehr (ein Fokuswechsel fragt trotzdem). Gezählt wird die Zeit seit der ersten Antwort `pending`, nicht die Zahl der Abfragen, weil der Wächter nach Uploads denselben Cache-Eintrag abfragt.

## Begründung

- **Schlüssel vom Client** statt Erkennung gleicher Anfragen am Server: Nur der Client weiß, ob zwei gleiche Anfragen ein Vorgang sind oder zwei (zwei Uploads derselben Datei sind erlaubt und ergeben zwei Versionen). Das Muster ist verbreitet (Stripe, IETF-Entwurf `Idempotency-Key`).
- **Akteur samt Token**: Ein Agent mit mehreren Tokens (etwa je Rechner) könnte sonst mit einem erratenen oder wiederverwendeten Schlüssel die Antworten eines anderen Tokens sehen, auch eines, das auf andere Projekte beschränkt ist.
- **Belegen vor dem Lesen des Bodys**: Die einfachste Sperre, die über Prozesse hinweg gilt (Primärschlüssel und Transaktion); sie deckt auch langsame Bodies ab.
- **Nur Erfolg speichern**: Ein Fehler ist meist behebbar (Blob fehlte, Slug vergeben); wäre er gespeichert, bräuchte der Client nach dem Beheben einen neuen Schlüssel und verlöre den Schutz.
- **Signatur neu ableiten**: hält die Datenbank frei von Geheimnissen, die bis zu einer Stunde gelten, ohne dass der Client etwas merkt.
- **Codes statt Sätze**: Die Sprache entscheidet die Oberfläche, nicht der Server; Agenten (#56) können auf Codes reagieren. Ein Satz in der Datenbank wäre in der englischen Oberfläche Deutsch geblieben.
- **Zeitlimit endgültig**: Ein Bild, an dem sharp zwei Minuten hängt, hängt beim nächsten Versuch wieder; fünf Versuche hielten die Warteschlange zehn Minuten auf. Neu erzeugen (F-85) bleibt möglich.

## Verworfen

- **Schlüssel Pflicht**: brächte alle bestehenden Skripte zum Scheitern; ohne Schlüssel verhalten sich die Routen wie bisher.
- **Fehler speichern** (wie Stripe auch 4xx): siehe Begründung.
- **Sperre im Prozess** (ein `Set` wie bei Uploads, ADR 0009): gälte nur je Prozess, und die Zeile für die Antwort braucht es ohnehin.
- **Antwort samt URL speichern**: Geheimnis in der Datenbank.
- **Fingerabdruck über normalisiertes JSON**: Eine Wiederholung schickt dieselben Bytes; Normalisieren kostet und verdeckte echte Unterschiede (Reihenfolge von Kandidaten).
- **Alte Sätze per Migration in Codes umschreiben**: JSON in `versions.metadata` per SQL umzubauen ist fehleranfällig; die Web-UI erkennt die wenigen bekannten Sätze.
- **Abbrechen eines hängenden Jobs**: In Node lässt sich ein laufendes Promise nicht beenden; ein eigener Prozess je Job wäre für N-2 zu schwer.

## Konsequenzen

- Neu: Tabelle `idempotency_keys`, Spalten `jobs.error_code` und `jobs.error_params`, Fehlercodes `invalid_idempotency_key` (400), `idempotency_in_progress` (409), `intent_expired` (410), `idempotency_key_reused` (422), Header `Idempotent-Replayed` (in der OpenAPI-Beschreibung an den Antworten); `RenditionList.error` ist `Notice | string` statt `string`, `metadata.auto.warnings` enthält `Notice`-Objekte statt Sätzen.
- Eine Wiederholung liefert den Stand von damals (etwa das Asset, wie es beim Anlegen war), nicht den aktuellen.
- Je erfolgreicher Anfrage mit Schlüssel eine Zeile, 24 Stunden lang; bei vielen Agenten wächst die Tabelle mit der Upload-Rate eines Tages.
- Ein Job, der länger als sein Limit braucht, scheitert, auch wenn er fertig geworden wäre; das Limit muss zur Hardware passen.
- Laufen mehrere Server-Prozesse (nicht vorgesehen, N-2), bleibt die Idempotenz sicher (Datenbank); `releaseRunningJobs` beim Start nähme aber weiter die Jobs der anderen.
- Wirft ein Handler **nach** dem Commit seiner Änderung (etwa beim Bauen der Antwort), gibt `idempotent()` den Schlüssel frei (`releaseIdempotencyKey` in `apps/server/src/idempotency.ts`): Eine Wiederholung mit demselben Schlüssel legt dann ein zweites Mal an. Heute erreicht das keine Route (Befund aus dem M4-Review, #107); die Routen aus M5 (Einladung, Mitglied, Reset-Link) haben bewusst kein `idempotent()`. Eine saubere generische Lösung gibt es nicht. Bewusst nicht behoben (#107, Punkt 5, mit #217 gestrichen): Wer `idempotent()` an eine neue anlegende Route hängt, prüft, dass ihr Handler nach dem Commit nicht mehr wirft, und öffnet den Punkt sonst wieder.
