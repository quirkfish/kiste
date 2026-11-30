import { PRODUCT_NAME } from "@kiste/core";
import { type ComponentProps, type ReactNode, useId } from "react";
import { useTranslation } from "react-i18next";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { errorText } from "@/lib/errors";
import { cn } from "@/lib/utils";

/**
 * Seite ohne App-Rahmen für Einrichtung, Anmeldung und Konto-Links. Die Ränder weichen Kerbe und Home-Balken aus
 * (`viewport-fit=cover`): Quer am Handy lag das Ende der Karte sonst unter dem Streifen unten.
 */
export function AuthPage({ title, children }: { title: string; children: ReactNode }) {
  return (
    <main className="grid min-h-dvh place-items-center pt-[max(1rem,env(safe-area-inset-top))] pr-[max(1rem,env(safe-area-inset-right))] pb-[max(1rem,env(safe-area-inset-bottom))] pl-[max(1rem,env(safe-area-inset-left))]">
      <div className="w-full max-w-sm rounded-xl border bg-card p-6 text-card-foreground shadow-sm">
        <p className="font-semibold text-muted-foreground text-sm">{PRODUCT_NAME}</p>
        <h1 className="mb-4 font-semibold text-2xl">{title}</h1>
        {children}
      </div>
    </main>
  );
}

/** Beschriftung und optionaler Hinweis um ein Eingabeelement; `children` bekommt die ARIA-Attribute. */
function Labelled({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: string;
  children: (aria: { id: string; "aria-describedby"?: string }) => ReactNode;
}) {
  const id = useId();
  return (
    <div className="grid gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      {children({ id, "aria-describedby": hint ? `${id}-hint` : undefined })}
      {hint && (
        <p id={`${id}-hint`} className="text-muted-foreground text-xs">
          {hint}
        </p>
      )}
    </div>
  );
}

/** Beschriftetes Eingabefeld mit optionalem Hinweis. */
export function Field({
  label,
  hint,
  ...props
}: { label: string; hint?: string } & ComponentProps<"input">) {
  return (
    <Labelled label={label} hint={hint}>
      {(aria) => <Input {...aria} {...props} />}
    </Labelled>
  );
}

/** Beschriftete Auswahl (native `<select>`: auf dem Handy mit dem Auswahldialog des Systems) mit optionalem Hinweis. */
export function SelectField({
  label,
  hint,
  className,
  ...props
}: { label: string; hint?: string } & ComponentProps<"select">) {
  return (
    <Labelled label={label} hint={hint}>
      {(aria) => (
        <select
          {...aria}
          {...props}
          className={cn(
            "h-8 w-full min-w-0 rounded-lg border border-input bg-card px-2 text-base outline-none transition-colors focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50 max-lg:min-h-11 lg:text-sm",
            className,
          )}
        />
      )}
    </Labelled>
  );
}

/** Beschriftetes mehrzeiliges Eingabefeld mit optionalem Hinweis. */
export function TextAreaField({
  label,
  hint,
  ...props
}: { label: string; hint?: string } & ComponentProps<"textarea">) {
  return (
    <Labelled label={label} hint={hint}>
      {(aria) => <Textarea {...aria} {...props} />}
    </Labelled>
  );
}

/**
 * Übersetzte Meldung zu einem API-Fehler (`error.code`) oder einem eigenen Fehler (`error.message`);
 * `scope` erlaubt eigene Texte pro Bereich (siehe `errorText`).
 */
export function FormError({ error, scope }: { error: Error | null; scope?: string }) {
  const { t } = useTranslation();
  if (!error) return null;
  return (
    <p role="alert" className="text-destructive text-sm">
      {errorText(t, error, scope)}
    </p>
  );
}

/** Wert eines Formularfelds als String. */
export const field = (form: FormData, name: string) => String(form.get(name) ?? "");
