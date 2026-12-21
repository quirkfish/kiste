# ADR 0030: License – AGPL-3.0 for the application, MIT for the API client

- Status: accepted
- Date: 2026-12-01

## Context

Kiste is going to be published as open source under `quirkfish/kiste` (Quirkfish Studio). It is a server application that people host themselves; agents and tools talk to it over REST, the CLI and MCP. Studios may want to call Kiste from their own, possibly closed, tools. Whether Quirkfish will ever offer Kiste as a hosted service is open.

## Decision

1. **AGPL-3.0-only** for everything in this repository (`LICENSE` at the root): server, web app, `packages/core`, `packages/cli`.
2. **MIT** for the API client `packages/api` (`packages/api/LICENSE`, including the generated `openapi.json` and `schema.ts`). It depends only on `openapi-fetch` (MIT) and must never import from the AGPL packages.
3. Every `package.json` names its license as an SPDX identifier.
4. **No CLA.** Outside contributions are accepted under the Developer Certificate of Origin (`Signed-off-by:` on each commit). Contributions are licensed under the license of the package they touch.

## Reasons

- Running Kiste, also modified, inside a studio carries no obligations. Only someone who offers a *modified* Kiste to others over a network has to publish the changes. This keeps a closed hosted fork of Kiste from appearing, while Quirkfish itself may host Kiste at any time, since it publishes its changes anyway.
- Moving from AGPL to a permissive license later is possible; the reverse is not (released versions stay permissive forever). Starting strict keeps the option.
- Integrations that import the client into closed tools would be blocked by the AGPL; the client is a thin, generated layer, so MIT costs nothing. Calling the CLI from scripts does not make those scripts derivative works.

## Rejected

- **MIT or Apache-2.0 for everything:** widest adoption, but allows closed hosted forks; the target audience (small studios, self-hosters) is not deterred by the AGPL.
- **AGPL with a CLA:** only needed for relicensing or selling commercial licenses; dual licensing rarely sells for tools of this size, and a CLA keeps some contributors away. Consequence: once others have contributed, relicensing needs their consent.
- **Source-available licenses (BSL, SSPL, Sustainable Use):** not OSI-approved, against the goal of an open-source project.
- **AGPL-3.0-or-later:** would let future FSF versions apply without a decision here.

## Consequences

- `LICENSE` (AGPL-3.0 text from gnu.org), `packages/api/LICENSE` (MIT), `license` fields in all `package.json`.
- Contributions are signed off under the Developer Certificate of Origin instead of a CLA; a DCO check runs on pull requests (`CONTRIBUTING.md`).
- The CLI bundle served by the server carries the AGPL notice in its header; the web app serves the notices of everything it bundles at `/third-party-licenses.txt`.
