# CLAUDE.md – Regeln für die Arbeit an Kiste

## Quellen
- Anforderungen: `docs/requirements.md` (Anforderungs-IDs wie F-10, N-4)
- Entscheidungen: `docs/decisions/` (ADRs, fortlaufend nummeriert). Neue Architekturentscheidungen bekommen ein neues ADR.
- Aufgaben und Specs: **nur** GitHub-Issues in den Milestones M0–M7. Der Issue-Text ist die Spec.

## Issues
- Format: Goal, Context, Steps, Acceptance criteria, Out of scope, Depends on.
- Labels: `area:*` (server, web, cli, mcp, storage, infra, docs), `needs-owner` (👤 Schritt von Rainer), `decision` (⚠️ Entscheidung von Rainer), `needs-spec` (entworfen, aber noch nicht freigegeben – **nicht umsetzen**).
- Detailplanung nur einen Meilenstein voraus.
- Ist ein Issue unklar oder widerspricht es den Anforderungen: nachfragen statt raten.

## Ablauf pro Issue
1. Feature-Branch `<nummer>-<kurzname>` von aktuellem `main`.
2. Umsetzen, Tests schreiben, lokal `pnpm lint && pnpm typecheck && pnpm test` grün.
3. PR mit `Closes #<nummer>`, kurze Beschreibung, was und warum.
4. PR bekommt das Label `automerge` (`gh api repos/:owner/:repo/issues/<nummer>/labels -f 'labels[]=automerge'`). Der CI-Job `automerge` mergt nach grüner CI selbst per Squash, ohne Rückfrage. Ohne Label nur, wenn Rainer erst prüfen will.
5. Merge als Squash; Titel ist der PR-Titel (Conventional Commit). Schlägt die CI fehl: Ursache beheben, pushen, der Job läuft erneut.

## Code
- TypeScript `strict`, keine `any` ohne Kommentar mit Begründung.
- Zod-Schemas sind die einzige Quelle für API-Typen; OpenAPI wird daraus erzeugt, der Client aus OpenAPI.
- Domänenlogik in `packages/core`, nicht in Route-Handlern.
- Node führt TypeScript direkt aus (ADR 0002): relative Imports mit `.ts`-Endung, keine `enum`/`namespace`/Parameter-Properties.
- Dateien vom Nutzer werden nie ausgeführt oder ungeprüft als HTML ausgeliefert.
- Keine neuen Abhängigkeiten ohne Grund; Lizenz muss OSI-kompatibel sein.
- Kommentare auf Deutsch oder Englisch, aber pro Datei einheitlich; Code-Bezeichner auf Englisch.
- Commit-Nachrichten (auch Squash-Merges) als Conventional Commits auf Englisch, z. B. `feat(server): add health endpoint`. Keine `Co-authored-by`-Zeilen am Ende.

## Umgebung
- In Cloud-Sessions geht `gh` nur über die REST-API (`gh api …`), GraphQL (z. B. `gh pr create`, `gh issue list`) ist gesperrt.
