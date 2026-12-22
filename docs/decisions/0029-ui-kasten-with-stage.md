# ADR 0029: "Kasten" UI with a stage: Start instead of the inbox, a style of its own

- Status: accepted
- Date: 2026-11-30, amended 2026-12-22 (sign-in page and source link, see the end)
- Amends [ADR 0012](0012-web-ui-workshop-and-library.md) (sidebar, look, colours, radii, fonts), [ADR 0021](0021-inbox-only-for-questions.md) and [ADR 0025](0025-cast-and-pass.md) (the inbox is no longer a page; cast and pass stay, their look changes). [ADR 0015](0015-phone-layout.md) still applies.
- Clickable mockup: [0029-mockup.html](0029-mockup.html), direction "D · A with stage" (light/dark, phone width). Only the mockup loads its fonts from Google Fonts; the app hosts them itself (section 4).

## Context

Kiste worked well, but its interface had not kept up with it. A review of the running instance on desktop and phone width found:

- **The inbox was empty and still the home page.** "Waiting for you" stood at 0. The only information on the page was in the empty state: a list of projects with new assets, an overview dressed up as an inbox. The right half of the page showed nothing.
- **The sidebar carried too much.** Four groups; "All assets" and "Search" opened the same page; counts were cut off; the bar scrolled sideways; agents and "Manage" sat below the fold. Letter avatars did not tell projects apart when several started with the same letter.
- **Each project row had four equally weighted buttons** plus "History", across hundreds of rows in state "New", although judging happens in the pass. The notice "Not synced with the game yet" sat permanently in front of the content.
- **On the asset page the content came last:** title, description, six actions, status, approve/reject, tags and tag field came before the image; trash and guest link weighed as much as approve.
- **The pass** (ADR 0025), the best idea in the UI, looked like a form: a narrow middle column on an empty surface, variants as mini tabs.
- **The library started with 15 controls** (native select and date fields) before the first hit. `/projekte` showed Markdown raw.
- Everything was built from standard blocks (Radix/shadcn) in grey and blue; nothing told you it was Kiste.

The features were not the problem: states, pass, verdicts, roles and API hold up.

Goals:

- Start shows at a glance where something is new and leads into the pass with one click.
- Every project has a face (shape and colour) you recognise in the sidebar, on Start and in the project.
- Judging happens on a calm, neutral surface where only the content has colour.
- One action per row instead of four; rare actions behind a menu.
- A style of its own, made of few, reusable building blocks.

Not goals: changing the feature set; redesigning the admin, invitation, guest and sign-in pages (they inherit colours, fonts and building blocks); rebuilding the 3D, video and text viewers; a command palette (⌘K keeps jumping to the library's search field); a design system as a separate package. Never: losing a feature (whatever worked in the inbox, on the asset page or in the library still works afterwards); contrast below 4.5:1; inline `style` attributes in the HTML or external sources (ADR 0007, N-5); a task manager (requirements, section 7).

Three directions were shown on the same pages (Start, project, pass, asset, library, components):

- **A "Kasten":** Kiste ("crate") taken literally. Every project is a crate in its own colour, every asset a compartment in it; states are hang tags, verdicts keys with an edge. Light first, colourful, key-friendly on the phone.
- **B "Sichtung" (viewing):** grey, a top bar instead of a sidebar, variants as a film strip, verdicts as grease pencil marks. The best judging, but little identity (reminiscent of Lightroom) and projects only as a line.
- **C "Pult" (console):** indicator lights, level meters, dot-matrix digits, built for sound. The most character, the hardest to maintain (glow, font service, cramped on the phone).

The choice is A with the stage of B ("D"). The shell gives orientation and identity; the dark, neutral stage is fit for judging. One rule holds the mix together: **the stage is everything that judges content; marks sit on the content, hang tags on the asset.**

## Decision

### 1. Places

| Place | Address | Content |
|---|---|---|
| Start | `/` | project wall, "Questions for you", "With agents" |
| Project | `/p/<project>` and below | unchanged (cast, pass, asset, set, settings) |
| Library | `/library` | one sidebar entry; search field first, filters in a popover |
| Administration | in the user menu | users, agents, audit log as tabs under `/admin/…`; tokens, account |

**Removed:** the inbox as a page and as a sidebar entry, `/projekte`, the "Search" entry (⌘K stays), the sidebar groups "Workshop" and "Agents". Old addresses redirect: `/projekte` to `/`, `/?side=…` to `/`, `/?entry=<project>/<asset>` to that asset's page, `/search` to the library. The queries `GET /inbox` and `GET /inbox/counts` stay; they feed Start. Leaving the inbox also removed its type filter, the "new" dot per entry, working through it with `F` or `J`/`K`, and the "your turn" band on the asset page.

The **sidebar** contains: Kiste (brand), Start (with a dark count of "Questions for you" while it is above 0; it replaces the inbox count and keeps questions visible on every page), Library (with the ⌘K hint), the active projects (crate in the project colour, name, a quiet "n new"), "n empty projects", and at the bottom user, language (F-112) and light/dark (F-111). "With agents" has no count. Agents can be found as the creator filter of the library and in "With agents". The time of an agent's last activity is shown to global admins on its card under `/admin/agents` (`GET /agents` returns `lastActiveAt`).

### 2. Start (`/`)

- **Header:** "Start", date, "n new in m projects", on the right a search field that jumps to the library on ↵ (like ⌘K).
- **Project wall:** one tile per project with assets, ordered by number of new assets, then by size, then by name. Tile: crate, name, inventory strip, legend (only states with a count; "no game sync" while `usage_synced_at` is missing) and "Start pass · n" (with n = 0 "Open"). The **inventory strip** is the crate full of cells, one per asset in the colour of its state (proportional from 400 assets). Clicking the tile opens the project. Projects without assets appear as chips in a row "Empty", followed by "New project" (global admins).
- **Side column:** **"Questions for you"** is the former inbox side "Waiting for you" (ADR 0021): when empty a quiet sentence ("Nothing is waiting for you"), otherwise the entries grouped by project (title, reason), each linking to the page of the asset or set, where the decision is made as before. **"With agents"** is the former "Waiting for agents": a list with agent avatar (rounded square, ADR 0012), title, project, reason, date; linking to the set's page. Both lists scroll inside their card; there is no "show all".
- **Archived projects:** below the wall a collapsed section "Archived (n)" (only if n > 0) with "Restore" for project admins and global admins. Restoring needs no confirmation.
- **Editing and archiving** a project live in the "Settings" tab of the project page (project admins, ADR 0016), together with the colour (section 3). Archiving asks for confirmation, because the project's guest links pause too. The slug is shown there but never changed (ADR 0016). The description is rendered as Markdown and shortened to plain text in lists.
- **Phone:** one column, the side column below the wall.

There is no "continue pass": judged assets leave "New", so the next pass starts at the first new asset by itself (ADR 0025).

### 3. Project colour ("crate")

- **Palette** (ten colours; `ink` is the text on the colour, each ≥ 4.5:1):

  | Key | Colour | ink | Key | Colour | ink |
  |---|---|---|---|---|---|
  | `amber` | `#E8912D` | `#2A1600` | `rose` | `#CC3D68` | `#FFFFFF` |
  | `teal` | `#2A9D8F` | `#04201C` | `sky` | `#19A7C9` | `#021D25` |
  | `violet` | `#7E62D9` | `#FFFFFF` | `orchid` | `#9D52A8` | `#FFFFFF` |
  | `cobalt` | `#2F6AD0` | `#FFFFFF` | `moss` | `#5FA23A` | `#08200A` |
  | `olive` | `#9AA12C` | `#1B1D02` | `brick` | `#D2603A` | `#1F0A03` |

- **Assignment and storage:** column `projects.color` (a palette key, `PROJECT_COLORS`). A new project gets the next free colour in the order `amber`, `teal`, `violet`, `cobalt`, `rose`, `sky`, `orchid`, `moss`, `olive`, `brick` (if all are taken, the least used one). The migration assigns colours to existing projects by creation date. Project admins change the colour in the settings; it is stored with "Save", not on click, otherwise every arrow key would cause a change and an audit entry. `Project.color` is part of the API; `ProjectCreate.color` and `ProjectUpdate.color` are optional (so also for `create_project` in MCP and the CLI). An invalid colour gets 400 `validation_failed` like any other schema violation.
- **Use:** crate (sidebar, tile, project header), border of the inventory crate, background of the active sidebar entry and of the primary buttons of the project pages (including "Save" and "Add member" in the settings), current mark in the progress strip. Colour never carries meaning on its own: the name is next to it; the crate is a signpost, not information.
- **Technique:** the palette is a set of `[data-crate="<key>"]` rules in `index.css` (background `--crate`, text `--crate-ink`). So every hex value exists exactly once, `colors.test.ts` reads it from there, and no `style` attribute is created (ADR 0007).
- A number on the project colour ("Start pass · n", "n new" on the current project in the sidebar) is an inverted pill: background `crate-ink`, text `crate` (`CRATE_COUNT` in `crate.tsx`). Its contrast is that of the base colour (≥ 4.53:1); darkening the background with black instead fell below 4.5:1 for several colours.
- The primary button in the project colour has a focus outline in `foreground` with a 2 px offset, because `ring` would fall below 3:1 on some project colours.

### 4. Shell

- **Fonts** (self-hosted via `@fontsource-variable/*`, licence OFL-1.1, N-5): **Bricolage Grotesque** for titles and large numbers (width 90 %), **Hanken Grotesk** for the interface, **JetBrains Mono** for paths, seeds and commands. Instrument Sans is gone. Scale: page title 34/700, tile title 21/700, row title 16/600, text 14, meta 12–13, large number 36/700.
- **Colours** (names as in `index.css`; they replace the values of ADR 0012; `colors.test.ts` checks them). Computed against the test's rules: every text colour on every surface ≥ 4.5:1, focus ring ≥ 3:1.

  | Token | light | dark |
  |---|---|---|
  | `background`, `sidebar` | `#E2E8EE` | `#0E1318` |
  | `muted` (work surface) | `#F4F6F9` | `#171E25` |
  | `card`, `popover` | `#FFFFFF` | `#202933` |
  | `border` | `#D3DBE3` | `#2A3541` |
  | `foreground` | `#14212D` | `#EAF0F5` |
  | `muted-foreground` (the only muted text tone) | `#4A5D70` | `#A8B7C5` |
  | `primary` / `primary-foreground` | `#14212D` / `#FFFFFF` | `#EAF0F5` / `#0E1318` |
  | `secondary`, `accent` (hover) | `#E8EDF2` | `#26313C` / `#2B3744` |
  | `signal`, `ring` / `signal-foreground` | `#2C52C4` / `#FFFFFF` | `#93ABFF` / `#0E1318` |
  | `destructive` | `#B3392A` | `#FF8E7B` |
  | `edge` (edge, not text) | `#CDD6DF` | `#0B0F13` |

  The status tokens (draft, in review, approved, rejected) stay as in `index.css`. **`state-*` tokens** for the cast states (text on background, light | dark): `attn` `#8F5B00` on `#FCEBC2` | `#F2B92E` on `#3A2F12`; `new` `#2C52C4` on `#DBE4FB` | `#93ABFF` on `#1D2A50`; `game` `#17704F` on `#CFEADD` | `#5FD3A2` on `#163A2C`; `need` `#85378A` on `#EFD9F0` | `#DC9FDF` on `#3B2441`; `left` `#AD3825` on `#F7D9D2` | `#FF8E7B` on `#41201A`; `never` `#4F6070` on `#DFE6ED` | `#9BAAB9` on `#26313C`; `stock` `#46688A` on `#D9E5F0` | `#8FB0D1` on `#22313F`.

  Further tokens: `verdict-pass` and `verdict-pass-foreground` (the solid green "Looks good" key), `input` (field border, 3:1 against card and work surface) and the `sidebar-*` tokens, derived from the table.
- **Surfaces:** `bg-muted` is only the work surface (`main`); other fills use `secondary`, hover `accent`, skeletons `foreground/8`. Fields have their own `card` background and stand only on `card`, `popover` and `muted`, where `input` reaches ≥ 3:1. On `background`, `secondary` and `accent` it would not (2.75 to 2.89:1), so a field there needs a `card` surface below it or a darker `input`. Disabled fields (`secondary`) are exempt under WCAG 1.4.11. The `destructive` button is tinted (light 10 % at rest and 12 % on hover, dark 15 % and 20 %) so its text keeps ≥ 4.5:1. The focus ring is fully opaque app-wide (≥ 3:1); a test searches the source for translucent rings.
- **Shapes:** stage and tile 26–28 px, panel 22–24, row 20, key 15 (small 12), field 16, pill 999. The radii are a separate `@theme` block (`rounded-tile|panel|row|button|button-sm|field|pill`), because an entry in `@theme inline` would produce self-referencing variables; `rounded-2xl` to `rounded-4xl` are not smaller than `rounded-xl`. A hang tag has a point (11 px) and a hole on the left. Instead of soft shadows, an **edge** (3 px `edge` below key, row, tile: colour `edge` plus shadow `shadow-edge`; `cn` from `@/lib/utils` knows both). A key gives way by 2 px when pressed.
- **Heights on desktop:** key and field 36 px; below `lg` the 44 px rule still applies.
- **Building blocks:** the existing Radix blocks (`Button`, `Badge`, `Input`, `Dialog`, `DropdownMenu`, `Skeleton`, `Textarea`) get the new look. New are **Crate**, **HangTag** (state), **VerdictKey** (verdict with embossed shortcut: Looks good, None fits, Comment; "Comment" is yellow, `state-attn`), **SegmentedControl** (instead of native selects for type, view, status; a radio group with `role="radiogroup"`/`radio`, `aria-checked`, one tab stop and arrow keys), **filter popover**, **inventory strip** and **progress strip**. The 44 px rule of the button (ADR 0015) applies to all of them.

### 5. Stage

- **What the stage is:** the pass, the viewers for image, 3D, video and sound including comparison (slider), the candidate view of the set page and the preview of the library. Text, Markdown, JSON and file info stay in the shell (reading surface).
- **Always dark and neutral, in both themes:** surface `#0D0D0F`, text `#ECECEE` (16.5:1) and `#A9A9B1` (8.3:1), line `#2E2E33`, film strip `#0A0A0B`. Focus ring on the stage: `stage-ring` `#93ABFF` (8.8:1; the shell's `ring` would only reach 2.9:1 in light mode). No tint; the content is never tinted. Waveform white (not in the project colour), checkerboard dark (a switch makes it light). The stage has its own tokens (`stage-*`, plus `stage-favorite` `#FFD23F` for the favorite mark and the "Looks good" ring, `stage-favorite-foreground`, `stage-mark-none` `#FF6B57` for the "None fits" cross, and the utility `film-perforation`). A building block `Stage` sets them, so no dark surface is created ad hoc. `.stage` redefines all tokens the blocks in `components/ui/*` read, and `@custom-variant dark` also applies inside the stage, so keys, fields and menus work on the stage without their own variants. A `StageSkeleton` keeps the stage size while loading.
- **Stage height:** on desktop, pass, asset page and set page are one column of window height; the stage takes the rest via flex, and `useStageFit` derives `--stage-height` from it (area minus the viewer's toolbar and buttons). The stage is at least 10 rem high (asset page 18 rem); below that the page scrolls. Video follows the viewer's fixed height on desktop and the video's aspect ratio on the phone.
- **Variants as a film strip:** a dark bar with a row of perforations above and below, per variant a preview and number in a narrow font (width 75 %), the agent's favorite with a yellow mark, the selected one with a white frame. Each entry is a toggle with `aria-pressed`; the arrow keys stay with the pass.
- **Verdict as a grease pencil mark on the content:** "Looks good" a yellow ring, "None fits" a red cross (an SVG stroke with slight jitter); "Take" on another variant carries the ring like "Looks good"; "Comment" has no mark. The mark is drawn in 0.4 s on the judged asset, and the pass stays there for that time; the verdict keys rest meanwhile (and on the next asset for another 300 ms after it appears, `PASS_TIMING`). A mark of the previous asset never appears over the next one, where it would read as that asset's verdict. Commenting moves on without a pause; browsing, "Undo" and the end remove the mark at once. Going back with `←` to a judged asset shows its mark without drawing. With `prefers-reduced-motion` the mark appears at once; the pause stays. Setting `PASS_TIMING.markDrawMs` to 0 trades the feedback for speed: the pass moves on immediately and no mark is drawn when going forward. The paths are scaled to the measured stage, because the mockup's technique makes the line fall apart in Chrome. The hang tag on the asset remains the state in the shell.
- **Progress** (`PROGRESS_BUTTONS`): up to 40 assets and in a wide view, one tick per asset with a jump (the current one outlined); beyond that and on the phone a strip of equal pieces without a jump (the current one in the project colour). The colours follow the four verdicts: confirmed green, repicked signal blue, none fits red, commented yellow, open neutral, using existing strong tones. The strip is hidden from screen readers; the count below it names the numbers ("27 confirmed · 1 repicked · 4 rejected · 8 commented · 240 open"). On desktop the progress sits below the keys, on the phone below the header, because the keys stick to the bottom there.
- **Keys below the stage** are shell keys: Looks good, None fits, Comment with their shortcuts (F-113, ADR 0025). On desktop there is no separate "Take #n" key: as in F-113, ↵ switches between "Looks good" and "Take #n", and the candidate is chosen in the film strip or by digit. "Others" exists only on the phone. The question mark opens the keyboard help instead of a permanent line below the stage.
- **Phone:** as in ADR 0015 (three large keys at the bottom, variants as a bar above them, progress as a bar).

### 6. Project page, asset page, library

- **Project page:** header with crate, name, description (two lines), "Start pass · n", "Upload". Below it a tab bar "Assets | Settings". Then the **state switches** (counts as in ADR 0025) and the inventory strip; the notice "Not synced with the game yet" as a slim line with "Set up" and "Hide" (remembered in the browser per user and project); the **type as a switch** (always all six types, without counts, because the API has no types per project); a search field that jumps on ↵ to this project's library (`/library?project=<project>&q=…`); **list or grid**; "Mark n in the project as seen".
  - A **row** (`RowActions`) and a grid card (`CastCard`) show preview, name, path and hang tag with the sentence on where things stand. Where `verdictPlace` names the row (state "New", reported fix), **Looks good** and **None fits** appear on hover or focus (always on the phone), with the 5 s hold and undo (ADR 0025), plus a "…" menu with Comment, "Needed for …" and History. Otherwise the menu has only "Needed for …" and History, and the verdicts are in the expanded row. `?open=<slug>` expands a row.
  - In state "Waiting for you" the way to the question is the row's action: in the list a button that stays visible; in the grid the first reason is on the card and "Open the question" is the first item of the "…" menu.
  - The grid is the default for image, 3D and video; the browser remembers list/grid per type filter (`kiste.castLayout.<type|all>`). In state "New", "Start pass · n" sticks to the bottom of the list (`PassDock`). Keyboard selection of rows (`J`/`K`) is not part of this ADR.
  - "Start pass · n" is one building block on tile, header and dock (`StartPassLink`) with an accessible name ("Start pass, n new"). Whoever may neither comment nor judge sees "View · n", because they can only browse in the pass.
- **Asset page, content first:** a slim header (back, title, tags for type and size, **status** with the status tokens, the in-game state from `usage` and `needed` if known, and the version; on the right Approve and Reject with their shortcuts `A` and `R`, and "…" with new version, guest link, move, "Needed for …", archive, trash). The cast states (New, Waiting for you) exist only in the cast, not on the asset. On the left the stage with tools above (zoom, background, marker) and a version bar below; on the right the tabs **Details** (description, tags, in game, provenance and runs, files, metadata, self-check, guest links with revoke), **Versions** (list, comparison, status history) and **Comments**. Nothing is lost; it moves into the tabs. The tabs have addresses (`?tab=versions|comments`), and `?thread=<id>` opens the comments at that thread; the feedback threads from `kiste feedback` and `list_open_feedback` link there (`?v=<n>&thread=<id>`). The version comparison chooses "Side by side | Slider" with the `SegmentedControl`.
- **Set page:** the contact sheet is on the stage. The large view (`?c=n`) has the film strip with digits `1`–`9` and, first, "Before" (the target's current version) on `V`, because `B` stays "Keep" here (in the pass `B` is "Before"); the previous/next links are gone, the arrows stay. "Before" shows the slider for two images (Before left, candidate right), otherwise the target's version alone and without markers, so no comment anchored in the target lands on the candidate. The bar with Looks good, Take, Keep and None fits sticks to the bottom (a card on desktop, full width on the phone).
- **Library:** search field first; active filters as chips; a "Filter" button opens the popover (kind: assets or candidate sets, type, status, in game, project, tag, creator, period, all-words switch, open comments, hide rejected, archived, deletion suggestions, trash). Type, kind, status and "in game" use the `SegmentedControl`; project is a native `<select>` and the period native date fields. The count on the filter button counts the chips except the project (the period once; "all words" counts), and "Reset filters" follows the same count and also resets "all words". Sorting as a menu; list or grid. Cards carry status (`StatusBadge` with the status tokens) and in-game state (`InGameTag`). Kept: the line "This is how an agent searches the same" with copy, the brief "Nothing suitable?" (F-47) below the hits, the selection (copy reference, compare, download) as a bar at the bottom, "Recently viewed" with an empty search field.

### 7. Motion, accessibility, phone

- Motion only in response to an action: a key gives way in 80 ms, row actions fade in within 120 ms, grease pencil 0.4 s, notice 0.22 s. `prefers-reduced-motion` removes everything except state changes.
- Actions that appear on hover also appear on focus (`:focus-within`). States always carry text, never colour alone. Crate and strips are hidden from screen readers; the legend names the numbers.
- Phone: the rules from ADR 0015 (threshold `lg`, 44 px, `PhoneSheet`, `expectPhoneFit`) stay; the sidebar remains the drawer, the header stays as before (menu, brand). `expectPhoneFit` also runs over Start. `PhoneSheet` deliberately does not trap focus: its content is a form that takes focus itself when opened; `Esc` closes it and returns focus to the trigger. Only the library's filter sheet is a modal dialog with a tab loop; its header with "Done" stays in place while scrolling.

### Reasons

- Start answers "in which project is what new and relevant" in one place; the inbox had mostly been empty since ADR 0021 and 0025, and its actions live in the cast (state "Waiting for you") and on the asset and set pages.
- A crate in the project colour solves finding projects again (shape and colour instead of a letter) and gives Kiste a face without inventing data: the strip shows numbers that already exist.
- The stage separates shell and content: on the dark, neutral surface only the asset has colour, so judging image, sound and model does not depend on the frame's colour. Neutral dark without a tint is the usual environment for looking at images critically. That it stands as a dark window in a light frame in the light theme is a price the mix pays (see Consequences).
- One action per row makes hundreds of rows readable; judging stays in the pass.
- Everything stays in Radix and Tailwind; new are tokens and a few building blocks, no new dependency except two fonts (OFL).

## Rejected

- **B or C as a whole:** see Context (B without identity, C with the highest maintenance cost and a cramped phone layout).
- **A without a stage:** image, waveform and model would sit on light, tinted surfaces. That dazzles in long sessions and colours the verdict (project colour, white frame); the neutral dark surface is the reason for the stage.
- **Keeping the inbox and improving its empty state:** it would remain a place with a mostly empty half and duplicate the cast.
- **A plain number overview on Start** (without crates): the numbers are already in the sidebar; the strip is the overview missing there.
- **Project colour computed from the slug:** with many projects and ten colours they collide. **Free colour choice:** the contrast of the text on it would not be guaranteed.
- **Setting the project colour as a CSS variable via React's `style` property:** it would spread the hex values over the code; the `data-crate` rules keep each value in one place.
- **Fonts from Google Fonts:** forbidden by ADR 0007 (`default-src 'self'`) and N-5.
- **Command palette (⌘K):** shown in the mockup, but a new feature and a new building block; later.
- **"Continue pass" with a stored position:** unnecessary, see section 2.
- **A line "Claude · 6 days ago" per tile:** the Start query does not provide it.

## Consequences

- **Contract:** `Project.color` and `ProjectCreate/Update.color`. Start needs the counts per state for **all** projects: `GET /cast/counts` returns per project `counts` (all six states, the same computation as the cast without type) and `syncedAt`. It is one query for all projects; Start and sidebar share the same fetch. Measured at 124 to 131 ms over 50 projects with 100,000 versions (limit N-3: 300 ms). There are no counts per type. OpenAPI and client are regenerated (`api:generate` without diff).
- **Database:** migration `0036_project_color`.
- **Dependencies:** `@fontsource-variable/bricolage-grotesque` and `@fontsource-variable/hanken-grotesk` were added, `@fontsource-variable/instrument-sans` removed (all OFL-1.1, self-hosted).
- **Tests:** `colors.test.ts` checks the values of this ADR, including `state-*`, `stage-*`, the `data-crate` palette and the tinted `destructive` button (read from `button.tsx`).
- Whoever decided inline in the inbox now opens the asset or set page: one click more, one place less. If "Questions for you" fills up again, the grouping by project and the verdicts in the cast rows carry the load.
- The mix needs discipline: dark surfaces are only created through `Stage`; new viewers run on it.
- In the light theme the stage stands as a dark window in a light frame (contrast intended). If that feels too harsh over time, the first adjustment is a darker frame around the stage in the light theme, not a lighter stage.

## Amendment 2026-12-22: sign-in page and source link

The sign-in page was left out above and only inherited colours and fonts; it was a plain card without any sign of what Kiste is. The frame it shares with setup, invitation and password reset (`AuthPage`) now shows the brand, one line on what Kiste does and a few crates standing on the card. The crates are decoration in fixed colours: before sign-in the page must not reveal anything about the projects. The version is not shown there either.

The user menu ends with links to the repository and to the release notes of the running version; pages without the menu have a source link at the foot. The address exists once (`SOURCE_URL`), so that a fork can point it to its own source (AGPL-3.0, section 13). Rejected: a permanent link in the sidebar (rarely needed, competes with the projects), an "About" dialog (two links do not need one) and an update check (every installation would contact GitHub).
