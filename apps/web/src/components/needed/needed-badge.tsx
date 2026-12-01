import { useTranslation } from "react-i18next";
import { Badge } from "@/components/ui/badge";

/** "Needed for itch" (ADR 0028); nothing without a purpose. */
export function NeededBadge({ purpose }: { purpose: string | null }) {
  const { t } = useTranslation();
  if (!purpose) return null;
  return (
    <Badge className="bg-status-review text-status-review-fg">{t("needed.for", { purpose })}</Badge>
  );
}
