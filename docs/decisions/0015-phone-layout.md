# ADR 0015: Phone layout of the web UI

- Status: accepted
- Date: 2026-10-20
- The pages these rules were first applied to (inbox, finale) no longer exist; [ADR 0020](0020-choice-with-agent-favorite.md), [ADR 0025](0025-cast-and-pass.md) and [ADR 0029](0029-ui-kasten-with-stage.md) replaced them. The rules below still apply to all pages, and ADR 0029 confirms them.

## Context

F-110 requires that reviewing, commenting and approving work on a phone. The first pages became single-column, but without polish: the drawer instead of the sidebar only applied below `md` (768 px), buttons were 40 px high on a phone, and a long line or code block in the text viewer widened the page to 1800 px.

## Decision

- **Breakpoint `lg`:** the phone layout applies below 1024 px, also in landscape: a drawer instead of the sidebar, and lists before details in two steps.
- **44 px:** every control below `lg` measures at least 44 px. This is one rule in the `Button` component (`max-lg:min-h-11 max-lg:min-w-11`); fields, chips, labelled checkboxes and links in the main flows follow it. The verdict keys at the bottom of the pass measure 56 px. Markers have an invisible 44 px tap area while the dot stays small.
- **Inputs:** fields have 16 px text below `lg`, otherwise iOS zooms in. No double-tap zoom (`touch-action: manipulation`); pinch zoom stays.
- **Sheets from below** (`PhoneSheet`) for anything that would otherwise be a side column or a dialog, such as the comment editor (also for points) and the library filters. `Esc` closes a sheet; its content keeps its state when the device rotates. The system draws the keyboard and the status bar; Kiste paints neither (`interactive-widget=resizes-content` where the browser supports it).
- **Edges:** `viewport-fit=cover` with `env(safe-area-inset-*)` on bars, sheets and the drawer.
- **Stages:** on a stage (zoomed image, 3D) the finger belongs to zooming and rotating. So a swipeable row also has arrows, and points are placed with a tap after switching the tool on.
- **The check is the rule:** `apps/web/e2e/phone.spec.ts` runs the pages of the main flows through `expectPhoneFit` (viewport 390×844, plus 360×740, 430×932 and two landscape sizes): nothing sticks out sideways, every control measures at least 44 px by its bounding box, and no field has text under 16 px. A deliberate overflow turns the test red.

### Reasons

- One rule in the component instead of many exceptions on single buttons: new buttons are large enough by themselves. As a side effect, administration and token pages also get slightly taller below `lg`.
- `lg` instead of `md`: a phone in landscape (about 740 to 850 px wide) should get the phone layout too; tablets in portrait (768 to 1023 px) fall into it as well.
- The test is the rule: whoever adds a page that scrolls sideways or has targets that are too small notices it in the test run.

## Rejected

- **Exceptions per button** instead of one rule in the component: easy to forget on every new button.
- **Breakpoint `md`:** a phone in landscape would get the desktop layout.

## Consequences

- What Playwright cannot do was not checked: a real keyboard and a real device. iOS Safari ignores `interactive-widget=resizes-content`; there a sheet sits behind the keyboard until iOS scrolls the focused field into view itself. Notch and home indicator are emulated through CDP; Safari itself was not tested.
- Not included: a native app, offline mode and push notifications (F-54).
- The main flows (start, pass, asset page, set page, library, points) are designed for the phone; all other pages get only the general rules (drawer, 44 px, 16 px).
