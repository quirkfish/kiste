import { StarIcon } from "lucide-react";
import { type ReactNode, useEffect, useRef } from "react";
import { Stage } from "@/components/ui/stage";
import { cn } from "@/lib/utils";

/** Ein Bild im Filmstreifen: eine Variante (Version, Kandidat) mit Vorschau und Nummer. */
export type FilmstripItem = {
  /** Eindeutig im Streifen; kommt mit `onSelect` zurück und steht in `data-item`. */
  id: string;
  /** Was groß auf dem Bild steht: die Nummer des Kandidaten oder ein Kürzel („B“). */
  number: string;
  /** Klein darunter, etwa die Version („v2“); optional. */
  caption?: string;
  /** Der zugängliche Name („Kandidat 2“, „Bisher · v2“); Favorit und Auswahl nennt der Streifen selbst nicht im Namen. */
  name: string;
  /** Die Vorschau (Thumbnail, Wellenform); der Streifen gibt ihr ein Feld von 56 × 42 px. */
  preview?: ReactNode;
  /** Der Favorit des Agenten: gelbe Marke mit Stern. Gehört er in den Namen, gibt ihn der Aufrufer mit `name` an. */
  favorite?: boolean;
  /** Das gewählte Bild: weißer Rahmen und `aria-pressed`. */
  selected?: boolean;
  disabled?: boolean;
  /** Die Taste für `aria-keyshortcuts` (`1`, `b`); behandelt wird sie beim Aufrufer. */
  keys?: string;
};

/**
 * Der Filmstreifen (ADR 0029, Abschnitt 5): die Varianten als dunkle Leiste mit Lochreihe oben und unten, je Bild Nummer
 * (Bricolage, Breite 75 %) und Vorschau, der Favorit des Agenten mit gelber Marke, das gewählte mit weißem Rahmen. Viele
 * Bilder scrollen waagerecht; das gewählte rückt dabei ins Bild.
 *
 * Bedienung: Jedes Bild ist ein Schalter (`aria-pressed`) und ein eigener Tab-Halt; gewählt wird mit Klick, Enter oder
 * Leertaste (`onSelect`). Die Pfeiltasten beansprucht der Streifen nicht (keine Radiogruppe wie `SegmentedControl`): Im
 * Durchgang blättern sie durch die Assets (F-113). Kürzel wie `1`–`9` behandelt der Aufrufer und nennt sie in `keys`.
 *
 * Der Vertrag ist schmal, damit auch die Set-Seite ihn nutzen kann: Einträge, `onSelect`, ein Name für die Gruppe und
 * `children` für, was hinter den Bildern im Streifen steht (etwa ein Link).
 */
export function Filmstrip({
  label,
  items,
  onSelect,
  children,
  className,
}: {
  /** Der Name der Gruppe („Varianten“). */
  label: string;
  items: readonly FilmstripItem[];
  onSelect: (id: string) => void;
  children?: ReactNode;
  className?: string;
}) {
  const scroller = useRef<HTMLDivElement>(null);
  const selected = items.find((item) => item.selected)?.id;
  // Das gewählte Bild ins Bild holen (gewählt mit einer Ziffer, außerhalb des sichtbaren Teils), nur waagerecht.
  useEffect(() => {
    const box = scroller.current;
    if (!box || selected === undefined) return;
    const cell = box.querySelector<HTMLElement>(`[data-item="${CSS.escape(selected)}"]`);
    if (!cell) return;
    const left = cell.offsetLeft - box.offsetLeft;
    if (left < box.scrollLeft || left + cell.offsetWidth > box.scrollLeft + box.clientWidth) {
      box.scrollTo?.({ left: left - (box.clientWidth - cell.offsetWidth) / 2 });
    }
  }, [selected]);
  return (
    <Stage
      role="group"
      aria-label={label}
      data-slot="filmstrip"
      surface="film"
      className={cn("film-perforation min-w-0 rounded-[18px]", className)}
    >
      {/* `relative`: Ein `sr-only` im Scroller verbreiterte sonst die Seite. */}
      <div
        ref={scroller}
        className="relative flex min-w-0 items-center gap-1.5 overflow-x-auto px-3 py-[17px] [scrollbar-width:thin] max-lg:py-3"
      >
        {items.map((item) => (
          <button
            key={item.id}
            type="button"
            data-item={item.id}
            aria-label={item.name}
            aria-pressed={item.selected ?? false}
            aria-keyshortcuts={item.keys}
            disabled={item.disabled}
            onClick={() => onSelect(item.id)}
            className={cn(
              "relative flex h-14 shrink-0 items-center gap-2 rounded-[3px] border bg-card pr-1.5 pl-2.5 text-stage-foreground outline-none transition-colors duration-80 hover:bg-accent focus-visible:outline-solid focus-visible:outline-3 focus-visible:outline-ring focus-visible:outline-offset-2 disabled:opacity-50 max-lg:h-11",
              item.selected && "border-stage-foreground ring-1 ring-stage-foreground",
            )}
          >
            <span aria-hidden className="grid min-w-4 justify-items-center leading-none">
              <span className="font-bold font-heading text-[17px] tracking-[0.06em] [font-stretch:75%]">
                {item.number}
              </span>
              {item.caption && (
                <span className="mt-0.5 font-mono text-[10px] text-stage-muted-foreground">
                  {item.caption}
                </span>
              )}
            </span>
            <span className="relative grid h-[42px] w-14 place-items-center overflow-hidden rounded-[2px] bg-secondary text-stage-muted-foreground max-lg:h-8 max-lg:w-[43px]">
              {item.preview}
            </span>
            {item.favorite && (
              <span
                aria-hidden
                data-slot="filmstrip-favorite"
                className="absolute top-0.5 right-0.5 grid h-4 place-items-center rounded-[2px] bg-stage-favorite px-1 text-stage-favorite-foreground"
              >
                <StarIcon className="size-2.5 fill-current" />
              </span>
            )}
          </button>
        ))}
        {children}
      </div>
    </Stage>
  );
}
