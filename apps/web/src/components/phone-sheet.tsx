import type { ReactNode, Ref } from "react";
import { useWide } from "@/lib/hooks";
import { cn } from "@/lib/utils";

/**
 * Ein Blatt von unten, solange die Seite die Handy-Fassung hat (unter `lg`, auch quer gehalten): Der Inhalt klebt am
 * unteren Rand, gepolstert um Kerbe und Home-Balken (`env(safe-area-inset-*)`), und ein Tuch dunkelt die Seite dahinter ab.
 * Ab `lg` ist es nur ein Block an der Stelle, an der es steht; der Inhalt zieht nie um, sein Zustand bleibt beim Drehen des
 * Geräts. Es fängt den Fokus nicht ein, und ein Tipp aufs Tuch schließt es nicht: Der Inhalt ist ein Formular, das den
 * Fokus selbst nimmt und mit „Abbrechen“ schließt (ein Tipp daneben ließe einen angefangenen Text verschwinden).
 */
export function PhoneSheet({
  id,
  label,
  className,
  ref,
  children,
}: {
  /** Für `aria-controls` des Knopfes, der das Blatt öffnet. */
  id?: string;
  /** Name des Blattes für Screenreader; am Rechner, wo es kein Blatt ist, bleibt er weg (das Formular darin hat seinen eigenen). */
  label: string;
  className?: string;
  ref?: Ref<HTMLFieldSetElement>;
  children: ReactNode;
}) {
  const wide = useWide();
  return (
    <>
      {/* Ein Tipp aufs Tuch nimmt dem Formular auch den Fokus nicht: Der Browser schickt nach einer Berührung ein `mousedown`
          an die Stelle, und das Tuch liegt dort schon, wenn das Blatt aus derselben Berührung entstand (ein Punkt im Bild). */}
      <div
        aria-hidden
        className="fixed inset-0 z-40 bg-black/40 lg:hidden"
        onMouseDown={(event) => event.preventDefault()}
      />
      <fieldset
        ref={ref}
        id={id}
        aria-label={wide ? undefined : label}
        className={cn(
          "m-0 min-w-0 border-0 p-0 max-lg:fixed max-lg:inset-x-0 max-lg:bottom-0 max-lg:z-50 max-lg:max-h-[85dvh] max-lg:overflow-y-auto max-lg:rounded-t-xl max-lg:border-t max-lg:bg-card max-lg:pt-4 max-lg:pr-[max(1rem,env(safe-area-inset-right))] max-lg:pb-[max(1rem,env(safe-area-inset-bottom))] max-lg:pl-[max(1rem,env(safe-area-inset-left))] max-lg:shadow-2xl",
          className,
        )}
      >
        {children}
      </fieldset>
    </>
  );
}
