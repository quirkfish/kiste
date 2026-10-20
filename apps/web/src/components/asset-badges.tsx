import type { SearchHit } from "@kiste/api";
import type { AssetType } from "@kiste/core";
import { cn } from "cn";
import {
  AudioLinesIcon,
  BotIcon,
  BoxIcon,
  CheckIcon,
  CircleDashedIcon,
  ClockIcon,
  FileIcon,
  FileTextIcon,
  ImageIcon,
  LayoutGridIcon,
  type LucideIcon,
  MessageSquareIcon,
  VideoIcon,
  XIcon,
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

/** Die Form des Status: Farbe allein trägt ihn nicht (neben dem Text steht ein Zeichen, das auch ohne Farbe unterscheidet). */
const STATUS_ICONS: Record<NonNullable<SearchHit["status"]>, LucideIcon> = {
  draft: CircleDashedIcon,
  review: ClockIcon,
  approved: CheckIcon,
  rejected: XIcon,
};

/** Status einer Version als Marke mit Form und Farbe. */
export function StatusBadge({ status }: { status: NonNullable<SearchHit["status"]> }) {
  const { t } = useTranslation();
  const Icon = STATUS_ICONS[status];
  return (
    <Badge className={cn("gap-1", STATUS_STYLES[status])}>
      <Icon className="size-3" aria-hidden />
      {t(`assets.status.${status}`)}
    </Badge>
  );
}

/** Die Zahl offener Kommentare als Marke (Signalfarbe, ADR 0012). */
export function OpenCommentsBadge({ count }: { count: number }) {
  const { t } = useTranslation();
  return (
    <Badge className="gap-1 bg-signal/10 text-signal">
      <MessageSquareIcon className="size-3" aria-hidden />
      {t("assets.openComments", { count })}
    </Badge>
  );
}

/** Die Marke eines Kandidaten-Sets; Status und Typ gibt es dort nicht. */
export function SetBadge() {
  const { t } = useTranslation();
  return (
    <Badge className="gap-1">
      <LayoutGridIcon className="size-3" aria-hidden />
      {t("sets.kind")}
    </Badge>
  );
}

/**
 * Wer etwas angelegt hat: Agenten sind abgerundete Quadrate mit Roboter-Symbol, Menschen Kreise mit Anfangsbuchstaben
 * (ADR 0012; die Form trägt die Unterscheidung, nicht die Farbe). Screenreader hören die Art dazu.
 */
export function CreatorMark({
  user,
}: {
  user: { name: string; handle: string; kind: "human" | "agent" };
}) {
  const { t } = useTranslation();
  const agent = user.kind === "agent";
  return (
    <span title={`@${user.handle}`} className="inline-flex min-w-0 items-center gap-1.5">
      <span
        aria-hidden
        className={cn(
          "grid size-5 shrink-0 place-items-center font-bold text-[10px]",
          agent
            ? "rounded-md bg-primary text-primary-foreground"
            : "rounded-full bg-muted-foreground text-card",
        )}
      >
        {agent ? <BotIcon className="size-3" /> : Array.from(user.name)[0]?.toUpperCase()}
      </span>
      <span className="truncate">{user.name}</span>
      <span className="sr-only">({t(`library.quickLook.kind.${user.kind}`)})</span>
    </span>
  );
}
