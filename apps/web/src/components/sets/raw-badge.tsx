import { HammerIcon } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Badge } from "@/components/ui/badge";

/** Die Marke „Rohmaterial“ eines Rohmaterial-Sets (ADR 0021): im Kopf des Sets und in den Läufen eines Assets. */
export function RawBadge() {
  const { t } = useTranslation();
  return (
    <Badge className="gap-1 bg-sky-100 text-sky-900 dark:bg-sky-500/20 dark:text-sky-200">
      <HammerIcon className="size-3" aria-hidden />
      {t("sets.raw.label")}
    </Badge>
  );
}
