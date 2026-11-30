import type { SearchHit, UserRef } from "@kiste/api";
import type { AssetType } from "@kiste/core";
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

/** Symbol je Asset-Typ: Platzhalter für fehlende Vorschauen und Viewer. */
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

/** Die Form des Status: Farbe allein trägt ihn nicht (neben dem Text steht ein Zeichen, das auch ohne Farbe unterscheidet). */
export const STATUS_ICONS: Record<NonNullable<SearchHit["status"]>, LucideIcon> = {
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
 * Wer etwas angelegt hat: die Marke von `Actor` (Agent ein abgerundetes Quadrat mit Roboter-Symbol, Mensch ein Kreis; die
 * Form trägt die Unterscheidung, ADR 0012) und der Name, am Handle als Hinweis. `sm` in Zeilen, `md` auf Karten.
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
 * „Im Spiel“ (ADR 0023) als Marke: die Versionen, die die Spiele laut letztem `kiste sync` benutzen. Ist darunter eine
 * andere als die aktuelle (irgendein Verbraucher liegt zurück, #379), sagt sie „Spiel nutzt v2, v3“; weicht eine Datei im Spiel ab, steht „lokal geändert“ dabei. Bei
 * „nicht mehr im Spiel“ eine leise Marke, bei „nie“ nichts.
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

/** Der Satz zu „Im Spiel“: „Im Spiel“ oder „Spiel nutzt v2, v3“, dazu „lokal geändert“. */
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
 * „Im Spiel“ als Anhänger (ADR 0029) an Karten und Zeilen der Bibliothek: derselbe Satz wie `InGameBadge`, im Ton des
 * Zustands (`game`, nicht mehr im Spiel `left`); bei „nie“ nichts.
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
