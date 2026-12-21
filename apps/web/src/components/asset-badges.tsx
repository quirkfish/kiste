import type { AssetType } from "@kiste/core";
import type { SearchHit, UserRef } from "@quirkfish/kiste-api";
import type { TFunction } from "i18next";
import {
  AudioLinesIcon,
  BoxIcon,
  CheckIcon,
  CircleDashedIcon,
  ClockIcon,
  FileIcon,
  FileTextIcon,
  Gamepad2Icon,
  ImageIcon,
  LayoutGridIcon,
  type LucideIcon,
  MessageSquareIcon,
  VideoIcon,
  XIcon,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import { Actor } from "@/components/actor";
import { Badge } from "@/components/ui/badge";
import { HangTag } from "@/components/ui/hang-tag";
import { cn } from "@/lib/utils";

/** Icon per asset type: placeholder for missing previews and viewers. */
export const TYPE_ICONS: Record<AssetType, LucideIcon> = {
  image: ImageIcon,
  model: BoxIcon,
  video: VideoIcon,
  audio: AudioLinesIcon,
  text: FileTextIcon,
  other: FileIcon,
};

export const STATUS_STYLES: Record<NonNullable<SearchHit["status"]>, string> = {
  draft: "bg-status-draft text-status-draft-fg",
  review: "bg-status-review text-status-review-fg",
  approved: "bg-status-approved text-status-approved-fg",
  rejected: "bg-status-rejected text-status-rejected-fg",
};

/** The shape of a status: colour alone does not carry it (next to the text is a mark that differs without colour too). */
export const STATUS_ICONS: Record<NonNullable<SearchHit["status"]>, LucideIcon> = {
  draft: CircleDashedIcon,
  review: ClockIcon,
  approved: CheckIcon,
  rejected: XIcon,
};

/** Status of a version as a badge with shape and colour. */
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

/** The number of open comments as a badge (signal colour, ADR 0012). */
export function OpenCommentsBadge({ count }: { count: number }) {
  const { t } = useTranslation();
  return (
    <Badge className="gap-1 bg-signal/10 text-signal">
      <MessageSquareIcon className="size-3" aria-hidden />
      {t("assets.openComments", { count })}
    </Badge>
  );
}

/** The badge of a candidate set; sets have no status or type. */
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
 * Who created something: the `Actor` badge (agent a rounded square with a robot icon, human a circle; the shape carries
 * the distinction, ADR 0012) and the name, with the handle as a tooltip. `sm` in rows, `md` on cards.
 */
export function CreatorMark({
  user,
  size,
}: {
  user: Pick<UserRef, "handle" | "kind" | "name">;
  size?: "sm" | "md";
}) {
  return (
    <span title={`@${user.handle}`} className="inline-flex min-w-0 items-center gap-1.5">
      <Actor user={user} size={size} />
      <span className="truncate">{user.name}</span>
    </span>
  );
}

/**
 * "In game" (ADR 0023) as a badge: the versions the games use according to the last `kiste sync`. If one of them is not
 * the current one (some consumer is behind), it says "Game uses v2, v3"; if a file in the game differs, "changed
 * locally" is added. "No longer in game" gets a quiet badge, "never" nothing.
 */
export function InGameBadge({
  usage,
  currentVersion,
}: {
  usage: SearchHit["usage"];
  currentVersion: number | null;
}) {
  const { t } = useTranslation();
  if (usage.state === "never") return null;
  if (usage.state === "left_game") {
    return <Badge className="text-muted-foreground">{t("assets.inGame.left")}</Badge>;
  }
  return (
    <Badge className="gap-1 bg-status-approved text-status-approved-fg">
      <Gamepad2Icon className="size-3" aria-hidden />
      {inGameText(t, usage, currentVersion)}
    </Badge>
  );
}

/** The sentence for "in game": "In game" or "Game uses v2, v3", plus "changed locally". */
function inGameText(
  t: TFunction,
  usage: SearchHit["usage"],
  currentVersion: number | null,
): string {
  const behind = currentVersion !== null && usage.versions.some((n) => n !== currentVersion);
  const label = behind
    ? t("assets.inGame.uses", { versions: usage.versions.map((n) => `v${n}`).join(", ") })
    : t("assets.inGame.in");
  return usage.modified ? `${label} · ${t("assets.inGame.modified")}` : label;
}

/**
 * "In game" as a hang tag (ADR 0029) on library cards and rows: the same sentence as `InGameBadge`, in the tone of the
 * state (`game`, no longer in game `left`); "never" shows nothing.
 */
export function InGameTag({
  usage,
  currentVersion,
}: {
  usage: SearchHit["usage"];
  currentVersion: number | null;
}) {
  const { t } = useTranslation();
  if (usage.state === "never") return null;
  if (usage.state === "left_game") return <HangTag tone="left">{t("assets.inGame.left")}</HangTag>;
  return (
    <HangTag tone="game">
      <Gamepad2Icon aria-hidden />
      {inGameText(t, usage, currentVersion)}
    </HangTag>
  );
}
