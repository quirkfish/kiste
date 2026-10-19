import type { Version } from "@kiste/api";
import { BotIcon, UserIcon } from "lucide-react";
import { useTranslation } from "react-i18next";
import { formatDateTime } from "@/lib/format";

/** Wer die Version angelegt hat; Mensch und Agent unterscheiden sich durch Symbol und Text. */
function Creator({ creator }: { creator: Version["creator"] }) {
  const { t } = useTranslation();
  if (!creator) return <span>{t("assetDetail.versions.creatorUnknown")}</span>;
  const Icon = creator.kind === "agent" ? BotIcon : UserIcon;
  return (
    <span className="inline-flex min-w-0 items-center gap-1">
      <Icon className="size-3.5 shrink-0" aria-hidden />
      <span className="truncate">{creator.name}</span>
      <span className="sr-only">({t(`assetDetail.versions.kind.${creator.kind}`)})</span>
    </span>
  );
}

/** Ersteller und Zeitpunkt einer Version in einer Zeile (Versionsliste, Vergleich). */
export function VersionByline({ version }: { version: Version }) {
  const { i18n } = useTranslation();
  return (
    <p className="flex min-w-0 flex-wrap items-center gap-x-2 text-muted-foreground text-xs">
      <Creator creator={version.creator} />
      <time dateTime={version.createdAt}>
        {formatDateTime(version.createdAt, i18n.resolvedLanguage)}
      </time>
    </p>
  );
}

/** Die Notiz zur Version; ohne Notiz steht nichts da. Lange Notizen scrollen. */
export function VersionNote({ version }: { version: Version }) {
  if (!version.note) return null;
  return (
    <p className="max-h-20 overflow-y-auto whitespace-pre-line break-words text-xs">
      {version.note}
    </p>
  );
}
