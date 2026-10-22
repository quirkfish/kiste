import { cn } from "cn";
import { ChevronLeftIcon, ChevronRightIcon, PauseIcon, PlayIcon, RepeatIcon } from "lucide-react";
import { type KeyboardEvent, type ReactNode, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { STAGE_SIZE, ToolButton } from "@/components/asset-detail/viewer-ui";
import { useShortcuts } from "@/components/shortcuts";
import { SpriteCanvas } from "@/components/sprite/sprite-canvas";
import {
  FIELD_LIMITS,
  prefersReducedMotion,
  type ResolvedSpriteSheet,
  SPRITE_BACKGROUNDS,
  type SpriteBackground,
  wrap,
} from "@/lib/sprite-sheet";

/** Hintergrund der Bühne je Wahl; das Schachbrett wie im Bild-Viewer (Quadrate zu 8 px). */
const BACKGROUND: Record<SpriteBackground, string> = {
  checker: "checkerboard",
  dark: "bg-neutral-900",
  light: "bg-white",
};

/** Die Tasten der Bühne; sie behandelt sie selbst (`role="application"`), die Hilfe führt sie auf. */
const STAGE_KEYS = [
  { key: " ", description: "viewer.sprite.shortcuts.play", stage: true },
  { key: "ArrowLeft", description: "viewer.sprite.shortcuts.previous", stage: true },
  { key: "ArrowRight", description: "viewer.sprite.shortcuts.next", stage: true },
] as const;

/**
 * Flipbook eines Sprite-Sheets (Viewer): spielt die Frames in einer Schleife ab (bei `prefers-reduced-motion` erst auf
 * Klick), mit Abspielen/Pause, Einzelbild vor und zurück, Bildrate, Schleife, Anzeige `n / N` und wählbarem Hintergrund
 * für Alpha. Auf der fokussierten Bühne: Leertaste oder `k` abspielen/anhalten, ←/→ (auch `,`/`.`) ein Frame zurück/vor,
 * Pos1/Ende erster/letzter Frame. `toolbar` hängt weitere Knöpfe an die Leiste (etwa „Ganzes Sheet“).
 */
export function SpritePlayer({
  src,
  sheet,
  alt,
  toolbar,
}: {
  src: string;
  sheet: ResolvedSpriteSheet;
  alt: string;
  toolbar?: ReactNode;
}) {
  const { t } = useTranslation();
  const [playing, setPlaying] = useState(() => !prefersReducedMotion());
  const [frame, setFrame] = useState(0);
  const [fps, setFps] = useState(sheet.fps);
  const [loop, setLoop] = useState(true);
  const [background, setBackground] = useState<SpriteBackground>("checker");
  const [failed, setFailed] = useState(false);
  const { frames } = sheet;
  // Ändert sich das Raster (Vorschau beim Nachtragen), bleibt der Frame im Bereich und die Bildrate folgt.
  const shown = Math.min(frame, frames - 1);
  useEffect(() => setFps(sheet.fps), [sheet.fps]);
  useShortcuts(STAGE_KEYS);

  useEffect(() => {
    if (!playing) return;
    const id = setInterval(
      () =>
        setFrame((current) => {
          const next = Math.min(current, frames - 1) + 1;
          return next < frames ? next : loop ? 0 : frames - 1;
        }),
      1000 / fps,
    );
    return () => clearInterval(id);
  }, [playing, fps, frames, loop]);
  // Ohne Schleife hält der Player am letzten Frame an.
  useEffect(() => {
    if (playing && !loop && shown === frames - 1) setPlaying(false);
  }, [playing, loop, shown, frames]);

  function toggle() {
    // Am Ende ohne Schleife beginnt „Abspielen“ von vorn.
    if (!playing && !loop && shown === frames - 1) setFrame(0);
    setPlaying(!playing);
  }
  function step(delta: number) {
    setPlaying(false);
    setFrame(wrap(shown + delta, frames));
  }
  function onKeyDown(event: KeyboardEvent) {
    const actions: Record<string, () => void> = {
      " ": toggle,
      k: toggle,
      ArrowLeft: () => step(-1),
      ",": () => step(-1),
      ArrowRight: () => step(1),
      ".": () => step(1),
      Home: () => {
        setPlaying(false);
        setFrame(0);
      },
      End: () => {
        setPlaying(false);
        setFrame(frames - 1);
      },
    };
    const action = actions[event.key];
    if (!action || event.ctrlKey || event.metaKey || event.altKey) return;
    event.preventDefault();
    event.stopPropagation();
    action();
  }

  return (
    <div data-slot="sprite-player" className="grid gap-2">
      <div
        role="application"
        // biome-ignore lint/a11y/noNoninteractiveTabindex: eigenes Bedienelement; es muss den Fokus bekommen, um Tasten anzunehmen
        tabIndex={0}
        aria-label={t("viewer.sprite.stage", { name: alt })}
        aria-keyshortcuts="Space K ArrowLeft ArrowRight Home End"
        data-background={background}
        onKeyDown={onKeyDown}
        onClick={toggle}
        style={{ ["--checker" as string]: "8px" }}
        className={cn(
          STAGE_SIZE,
          "grid w-full place-items-center overflow-hidden rounded-lg border p-2 outline-none focus-visible:ring-3 focus-visible:ring-ring/50",
          BACKGROUND[background],
        )}
      >
        <SpriteCanvas
          src={src}
          sheet={sheet}
          frame={shown}
          label={t("viewer.sprite.frame", { number: shown + 1, total: frames })}
          onLoadChange={(state) => setFailed(state === "failed")}
          className="size-full object-contain"
        />
      </div>
      {failed && (
        <p role="alert" className="text-destructive text-sm">
          {t("viewer.image.failed")}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <ToolButton
          label={t(playing ? "viewer.sprite.pause" : "viewer.sprite.play")}
          hint={t("shortcuts.keys.space")}
          onClick={toggle}
        >
          {playing ? <PauseIcon /> : <PlayIcon />}
        </ToolButton>
        <ToolButton
          label={t("viewer.sprite.previous")}
          hint={t("shortcuts.keys.left")}
          onClick={() => step(-1)}
        >
          <ChevronLeftIcon />
        </ToolButton>
        <ToolButton
          label={t("viewer.sprite.next")}
          hint={t("shortcuts.keys.right")}
          onClick={() => step(1)}
        >
          <ChevronRightIcon />
        </ToolButton>
        <span data-slot="sprite-counter" className="min-w-16 text-center text-sm tabular-nums">
          {shown + 1} / {frames}
        </span>
        <label className="flex items-center gap-1 text-sm">
          <input
            type="number"
            min={FIELD_LIMITS.fps.min}
            max={FIELD_LIMITS.fps.max}
            step={1}
            value={fps}
            aria-label={t("viewer.sprite.fps")}
            onChange={(event) => {
              const value = Number(event.target.value);
              if (Number.isFinite(value) && value >= FIELD_LIMITS.fps.min) {
                setFps(Math.min(value, FIELD_LIMITS.fps.max));
              }
            }}
            className="h-8 w-16 rounded-lg border border-input bg-card px-2 text-base tabular-nums outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 max-lg:min-h-11 lg:text-sm"
          />
          <span className="text-muted-foreground">{t("viewer.sprite.fpsUnit")}</span>
        </label>
        <ToolButton label={t("viewer.sprite.loop")} pressed={loop} onClick={() => setLoop(!loop)}>
          <RepeatIcon />
        </ToolButton>
        <fieldset className="flex items-center gap-1">
          <legend className="sr-only">{t("viewer.sprite.background.label")}</legend>
          {SPRITE_BACKGROUNDS.map((option) => (
            <ToolButton
              key={option}
              label={t(`viewer.sprite.background.${option}`)}
              pressed={background === option}
              onClick={() => setBackground(option)}
            >
              <span
                aria-hidden
                style={{ ["--checker" as string]: "4px" }}
                className={cn("size-4 rounded-sm border", BACKGROUND[option])}
              />
            </ToolButton>
          ))}
        </fieldset>
        {toolbar}
      </div>
    </div>
  );
}
