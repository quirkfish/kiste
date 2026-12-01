import { HammerIcon } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Badge } from "@/components/ui/badge";

/** The "Raw material" badge of a raw set (ADR 0021): in the set's header and in an asset's runs. */
export function RawBadge() {
  const { t } = useTranslation();
  return (
    <Badge className="gap-1 bg-sky-100 text-sky-900 dark:bg-sky-500/20 dark:text-sky-200">
      <HammerIcon className="size-3" aria-hidden />
      {t("sets.raw.label")}
    </Badge>
  );
}
