import type { SearchHit } from "@kiste/api";
import type { AssetType } from "@kiste/core";
import { cn } from "cn";
import {
  AudioLinesIcon,
  BoxIcon,
  FileIcon,
  FileTextIcon,
  ImageIcon,
  type LucideIcon,
  VideoIcon,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import { Badge } from "@/components/ui/badge";

/** Symbol je Asset-Typ: Platzhalter für fehlende Vorschauen und Viewer. */
export const TYPE_ICONS: Record<AssetType, LucideIcon> = {
  image: ImageIcon,
  model: BoxIcon,
  video: VideoIcon,
  audio: AudioLinesIcon,
  text: FileTextIcon,
  other: FileIcon,
};

const STATUS_STYLES: Record<NonNullable<SearchHit["status"]>, string> = {
  draft: "",
  review: "bg-amber-100 text-amber-900 dark:bg-amber-500/20 dark:text-amber-200",
  approved: "bg-green-100 text-green-900 dark:bg-green-500/20 dark:text-green-200",
  rejected: "bg-red-100 text-red-900 dark:bg-red-500/20 dark:text-red-200",
};

/** Status einer Version als farbige Marke. */
export function StatusBadge({ status }: { status: NonNullable<SearchHit["status"]> }) {
  const { t } = useTranslation();
  return <Badge className={cn(STATUS_STYLES[status])}>{t(`assets.status.${status}`)}</Badge>;
}
