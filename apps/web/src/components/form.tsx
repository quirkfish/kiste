import { PRODUCT_NAME } from "@kiste/core";
import { type ComponentProps, type ReactNode, useId } from "react";
import { useTranslation } from "react-i18next";
import { BrandMark, SourceLine } from "@/components/brand";
import { Crate } from "@/components/crate";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { errorText } from "@/lib/errors";
import { cn } from "@/lib/utils";

/**
 * Page without the app frame for setup, sign-in and account links: the brand, a few crates standing on the card, and
 * the source link. The crates are decoration in fixed colors and say nothing about the projects here. The margins avoid the notch and home indicator
 * (`viewport-fit=cover`): in landscape on a phone, the end of the card otherwise lay under the bottom strip.
 */
export function AuthPage({ title, children }: { title: string; children: ReactNode }) {
  const { t } = useTranslation();
  return (
    <main className="grid min-h-dvh place-items-center pt-[max(1rem,env(safe-area-inset-top))] pr-[max(1rem,env(safe-area-inset-right))] pb-[max(1rem,env(safe-area-inset-bottom))] pl-[max(1rem,env(safe-area-inset-left))]">
      <div className="grid w-full max-w-sm gap-5">
        <header className="grid justify-items-center gap-1 text-center">
          <p className="flex items-center gap-3 font-bold font-heading text-4xl tracking-tight">
            <BrandMark className="size-11 rounded-button-sm" />
            {PRODUCT_NAME}
          </p>
          <p className="text-muted-foreground">{t("auth.tagline")}</p>
        </header>
        <div>
          <div aria-hidden className="flex items-end justify-center gap-2">
            <Crate color="teal" size="lg" />
            <span className="grid justify-items-center">
              <Crate color="rose" size="md" />
              <Crate color="amber" size="xl" />
            </span>
            <Crate color="violet" size="lg" />
            <Crate color="cobalt" size="md" />
          </div>
          <div className="rounded-tile bg-card p-6 text-card-foreground shadow-edge">
            <h1 className="mb-4 font-bold font-heading text-2xl">{title}</h1>
            {children}
          </div>
        </div>
        <SourceLine />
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

/** Labelled input with optional hint; `prefix` stands fixed in front of the value and does not belong to it ("@"). */
export function Field({
  label,
  hint,
  prefix,
  className,
  ...props
}: { label: string; hint?: string; prefix?: string } & ComponentProps<"input">) {
  return (
    <Labelled label={label} hint={hint}>
      {(aria) =>
        prefix ? (
          <span className="relative block">
            <span
              aria-hidden
              className="pointer-events-none absolute inset-y-0 left-3 flex items-center text-base text-muted-foreground lg:text-sm"
            >
              {prefix}
            </span>
            <Input {...aria} {...props} className={cn("pl-8", className)} />
          </span>
        ) : (
          <Input {...aria} {...props} className={className} />
        )
      }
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
