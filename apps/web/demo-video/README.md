# Demo video

Films the demo video of Kiste by itself: an agent uploads a run, a human comments on it on the phone, the agent delivers
the next run, the human approves it. Nothing in it is mocked up: the pages are the real web UI in a real browser, the
terminal shows what the real CLI printed (lines that only repeat something are left out).

```bash
node apps/web/demo-video/capture.ts   # plays the story and films it, about 30 s
node apps/web/demo-video/render.ts    # builds out/kiste-demo.mp4 and out/demo.webp
node apps/web/demo-video/render.ts --stills 1,14,34   # only single frames, to check a change
```

- `instance.ts` starts a fresh container of the published image on `127.0.0.1:3000` and fills it. The container
  `kiste-demo-video` of an earlier run is removed first, with its data.
- `capture.ts` is the story: what is typed, tapped and commented.
- `stage.html` is the look: captions, phone, terminal, transitions. The scenes take their length from the takes.

The README of the repository shows `out/demo.webp` and two screenshots that `capture.ts` takes along the way
(`out/readme/*.png`). To update them, copy the first to `docs/images/` and convert the others:

```bash
ffmpeg -i out/readme/candidate-set.png -quality 82 ../../../docs/images/candidate-set.webp
```

Needs Podman (or Docker with `KISTE_DEMO_ENGINE=docker`), `ffmpeg` and Playwright's Chromium
(`KISTE_DEMO_BROWSER` points to another one). `KISTE_DEMO_IMAGE` picks the version that is filmed.

`art/` is not in the repository: the pictures belong to the game Kritzelkosmos and are not under Kiste's license. It
holds `run1/cover_{a,b,c}.png`, `run2/cover_{d,e,f}.png`, `banner.png`, `shot_{sea,boss,trex}.webp`, `trailer.mp4`,
`trailer-thumb.png` and `boss_music.ogg`.
