import { cn } from "cn";
import { ChevronLeftIcon, ChevronRightIcon } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";

/** Der Abstand der Karten zum Rand der Reihe, in dem sie einrasten (`px-4`, siehe `scroll-px-4`). */
const GUTTER = 16;

/** Die Karten der Reihe (`article`), von links nach rechts. */
const cardsOf = (row: HTMLElement) => [...row.querySelectorAll<HTMLElement>(":scope > article")];

/** Wo die Karte in der Reihe beginnt, gemessen vom Anfang des Inhalts der Reihe (nicht von der Seite). */
const leftOf = (row: HTMLElement, card: HTMLElement) =>
  card.getBoundingClientRect().left - row.getBoundingClientRect().left + row.scrollLeft;

/**
 * Die Karten des Finales. Am Handy (unter `md`) eine wischbare Reihe: Jede Karte füllt fast die Breite und rastet ein, die
 * nächste schaut am Rand heraus; darüber steht, welche Karte gerade vorn liegt („#11 · 2 von 3“), mit Pfeilen, denn auf
 * einer Bühne (Bild, 3D) gehört der Finger dem Zoomen und Drehen, und das Wischen gelingt nur daneben. Ab `md` stehen die
 * Karten nebeneinander wie bisher. Die Reihe ist die einzige Stelle der Handy-Fassung, die seitlich scrollt (`data-swipe`).
 * `numbers` sind die Nummern der Kandidaten in der Reihenfolge der Karten.
 */
export function CardRow({
  numbers,
  children,
}: {
  numbers: readonly number[];
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const row = useRef<HTMLFieldSetElement>(null);
  const [index, setIndex] = useState(0);

  // Vorn liegt die Karte, deren Mitte der Mitte der Reihe am nächsten ist.
  useEffect(() => {
    const element = row.current;
    if (!element) return;
    const update = () => {
      const middle = element.scrollLeft + element.clientWidth / 2;
      let nearest = 0;
      let best = Number.POSITIVE_INFINITY;
      cardsOf(element).forEach((card, i) => {
        const distance = Math.abs(leftOf(element, card) + card.offsetWidth / 2 - middle);
        if (distance < best) [nearest, best] = [i, distance];
      });
      setIndex(nearest);
    };
    update();
    element.addEventListener("scroll", update, { passive: true });
    return () => element.removeEventListener("scroll", update);
  }, []);

  const count = numbers.length;
  const current = Math.min(index, count - 1);
  function go(step: 1 | -1) {
    const element = row.current;
    const card = element && cardsOf(element)[current + step];
    if (!element || !card) return;
    const calm = window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches;
    element.scrollTo({ left: leftOf(element, card) - GUTTER, behavior: calm ? "auto" : "smooth" });
  }

  return (
    <>
      <div className="flex items-center gap-1 md:hidden">
        <Button
          type="button"
          variant="outline"
          size="icon"
          aria-label={t("finale.swipe.previous")}
          aria-disabled={current === 0 || undefined}
          onClick={() => go(-1)}
        >
          <ChevronLeftIcon />
        </Button>
        <p aria-live="polite" className="mono flex-1 text-center font-semibold text-sm">
          {t("finale.swipe.position", {
            number: numbers[current],
            index: current + 1,
            count,
          })}
        </p>
        <Button
          type="button"
          variant="outline"
          size="icon"
          aria-label={t("finale.swipe.next")}
          aria-disabled={current === count - 1 || undefined}
          onClick={() => go(1)}
        >
          <ChevronRightIcon />
        </Button>
      </div>
      <fieldset
        ref={row}
        data-swipe
        className={cn(
          // `relative`: Was darin absolut steht (Texte für Screenreader), gehört zur Reihe und wandert nicht an den Rand der Seite.
          "relative m-0 min-w-0 border-0 p-0",
          // Handy: eine Reihe, die bis an die Ränder der Seite reicht und einrastet; die Karten brauchen eine feste Breite.
          "flex snap-x snap-mandatory scroll-px-4 gap-3 overflow-x-auto overscroll-x-contain px-4 max-md:-mx-4 [&>article]:w-[calc(100%-1.75rem)] [&>article]:shrink-0 [&>article]:snap-start",
          // Ab `md` nebeneinander: so viele Spalten, wie mit 190 px je Karte passen.
          "md:mx-0 md:grid md:grid-cols-[repeat(auto-fit,minmax(min(190px,100%),1fr))] md:overflow-visible md:p-0 md:[&>article]:w-auto md:[&>article]:shrink",
        )}
      >
        <legend className="sr-only">{t("finale.cards")}</legend>
        {children}
      </fieldset>
    </>
  );
}
