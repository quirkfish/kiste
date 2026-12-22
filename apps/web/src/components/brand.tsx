import { PRODUCT_NAME } from "@kiste/core";
import { ArchiveIcon } from "lucide-react";
import type { ComponentProps } from "react";
import { useTranslation } from "react-i18next";
import { SOURCE_URL } from "@/lib/about";
import { cn } from "@/lib/utils";

/** The logo, the same drawing as `favicon.svg`. The name stands next to it, so it is hidden from screen readers. */
export function BrandMark({ className }: { className?: string }) {
  return (
    <span
      aria-hidden
      className={cn(
        "grid size-[30px] shrink-0 place-items-center rounded-lg bg-primary text-primary-foreground",
        className,
      )}
    >
      <ArchiveIcon className="size-[54%]" />
    </span>
  );
}

/** The GitHub mark (Octicons, MIT): Lucide has no brand icons. */
export function GitHubIcon(props: ComponentProps<"svg">) {
  return (
    <svg viewBox="0 0 16 16" fill="currentColor" aria-hidden {...props}>
      <path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0 0 16 8c0-4.42-3.58-8-8-8z" />
    </svg>
  );
}

/** "Kiste · Source code" at the foot of the pages without the app frame, where there is no user menu. */
export function SourceLine() {
  const { t } = useTranslation();
  return (
    <p className="text-center text-muted-foreground text-sm">
      {PRODUCT_NAME} ·{" "}
      <a
        href={SOURCE_URL}
        target="_blank"
        rel="noreferrer"
        className="inline-flex min-h-11 items-center rounded-sm underline underline-offset-4 hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring lg:min-h-0"
      >
        {t("about.source")}
      </a>
    </p>
  );
}
