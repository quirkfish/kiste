import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { errorText } from "@/lib/errors";
import { cn } from "@/lib/utils";

/** Platzhalter während des Ladens: `rows` Zeilen gleicher Höhe (`rowClassName`, Standard `h-16`). */
export function LoadingState({
  rows = 3,
  className,
  rowClassName = "h-16",
}: {
  rows?: number;
  className?: string;
  rowClassName?: string;
}) {
  const { t } = useTranslation();
  return (
    <div role="status" aria-label={t("common.loading")} className={cn("grid gap-3", className)}>
      {Array.from({ length: rows }, (_, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: statische Platzhalter ohne eigene Identität
        <Skeleton key={i} className={rowClassName} />
      ))}
    </div>
  );
}

/** Leere Liste, optional mit Hinweis und Aktion. */
export function EmptyState({
  title,
  hint,
  children,
}: {
  title: string;
  hint?: string;
  children?: ReactNode;
}) {
  return (
    <div className="grid justify-items-center gap-2 rounded-xl border border-dashed p-8 text-center">
      <p className="font-medium">{title}</p>
      {hint && <p className="text-muted-foreground text-sm">{hint}</p>}
      {children}
    </div>
  );
}

/**
 * Fehler einer Abfrage in der Sprache der Oberfläche (`error.code` des einheitlichen API-Formats), mit „Erneut
 * versuchen“ und weiteren Aktionen (`children`) daneben.
 */
export function ErrorState({
  error,
  onRetry,
  children,
}: {
  error: Error;
  onRetry?: () => void;
  children?: ReactNode;
}) {
  const { t } = useTranslation();
  return (
    <div
      role="alert"
      className="grid justify-items-start gap-2 rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-sm"
    >
      <p className="text-destructive">{errorText(t, error)}</p>
      {(onRetry || children) && (
        <div className="flex flex-wrap gap-2">
          {onRetry && (
            <Button variant="outline" size="sm" onClick={onRetry}>
              {t("common.retry")}
            </Button>
          )}
          {children}
        </div>
      )}
    </div>
  );
}

/** 404-Seite: unbekannte Adresse oder unbekanntes Projekt. */
export function NotFound() {
  const { t } = useTranslation();
  return (
    <div className="grid max-w-md justify-items-start gap-2">
      <h1 className="font-semibold text-2xl">{t("notFound.title")}</h1>
      <p className="text-muted-foreground">{t("notFound.description")}</p>
      <Button asChild variant="outline" className="mt-2">
        <Link to="/projekte">{t("notFound.back")}</Link>
      </Button>
    </div>
  );
}
