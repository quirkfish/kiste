import { useTranslation } from "react-i18next";
import { Badge } from "@/components/ui/badge";

/** „Gebraucht für itch“ (ADR 0028); ohne Zweck nichts. */
export function NeededBadge({ purpose }: { purpose: string | null }) {
  const { t } = useTranslation();
  if (!purpose) return null;
  return (
    <Badge className="bg-status-review text-status-review-fg">{t("needed.for", { purpose })}</Badge>
  );
}
