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
  draft: "bg-status-draft text-status-draft-fg",
  review: "bg-status-review text-status-review-fg",
  approved: "bg-status-approved text-status-approved-fg",
  rejected: "bg-status-rejected text-status-rejected-fg",
};

/** Status einer Version als farbige Marke. */
export function StatusBadge({ status }: { status: NonNullable<SearchHit["status"]> }) {
  const { t } = useTranslation();
  return <Badge className={cn(STATUS_STYLES[status])}>{t(`assets.status.${status}`)}</Badge>;
}
