import { KisteApiError } from "@kiste/api";
import { PRODUCT_NAME } from "@kiste/core";
import { type ComponentProps, type ReactNode, useId } from "react";
import { useTranslation } from "react-i18next";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

/** Seite ohne App-Rahmen für Einrichtung und Anmeldung. */
export function AuthPage({ title, children }: { title: string; children: ReactNode }) {
  return (
    <main className="grid min-h-dvh place-items-center p-4">
      <div className="w-full max-w-sm rounded-xl border bg-card p-6 text-card-foreground shadow-sm">
        <p className="font-semibold text-muted-foreground text-sm">{PRODUCT_NAME}</p>
        <h1 className="mb-4 font-semibold text-2xl">{title}</h1>
        {children}
      </div>
    </main>
  );
}

/** Beschriftetes Eingabefeld mit optionalem Hinweis. */
export function Field({
  label,
  hint,
  ...props
}: { label: string; hint?: string } & ComponentProps<"input">) {
  const id = useId();
  return (
    <div className="grid gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      <Input id={id} aria-describedby={hint ? `${id}-hint` : undefined} {...props} />
      {hint && (
        <p id={`${id}-hint`} className="text-muted-foreground text-xs">
          {hint}
        </p>
      )}
    </div>
  );
}

/** Übersetzte Meldung zu einem API-Fehler (`error.code`) oder einem eigenen Fehler (`error.message`). */
export function FormError({ error }: { error: Error | null }) {
  const { t } = useTranslation();
  if (!error) return null;
  const code = error instanceof KisteApiError ? error.code : error.message;
  return (
    <p role="alert" className="text-destructive text-sm">
      {t(`errors.${code}`, { defaultValue: t("errors.unknown") })}
    </p>
  );
}

/** Wert eines Formularfelds als String. */
export const field = (form: FormData, name: string) => String(form.get(name) ?? "");
