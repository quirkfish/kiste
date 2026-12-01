import { PRODUCT_NAME } from "@kiste/core";
import { type ComponentProps, type ReactNode, useId } from "react";
import { useTranslation } from "react-i18next";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { errorText } from "@/lib/errors";
import { cn } from "@/lib/utils";

/**
 * Page without the app frame for setup, sign-in and account links. The margins avoid the notch and home indicator
 * (`viewport-fit=cover`): in landscape on a phone, the end of the card otherwise lay under the bottom strip.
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

/** Label and optional hint around an input element; `children` receives the ARIA attributes. */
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

/** Labelled input with optional hint. */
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

/** Labelled select (native `<select>`: the system picker on phones) with optional hint. */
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

/** Labelled multi-line input with optional hint. */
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
 * Translated message for an API error (`error.code`) or a local error (`error.message`);
 * `scope` allows texts per area (see `errorText`).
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

/** A form field's value as a string. */
export const field = (form: FormData, name: string) => String(form.get(name) ?? "");
