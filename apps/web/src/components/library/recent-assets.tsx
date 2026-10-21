import { Link, useRouteContext } from "@tanstack/react-router";
import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { Thumbnail } from "@/components/asset-card";
import { readRecent } from "@/lib/recent";

/**
 * „Zuletzt angesehen“: eine Reihe der zuletzt geöffneten Assets, nur aus diesem Browser (`lib/recent.ts`). Die Bibliothek
 * zeigt sie ohne Suchtext; mit einem Projektfilter nur die dieses Projekts. Ohne Einträge steht nichts da.
 */
export function RecentAssets({ project }: { project?: string }) {
  const { t } = useTranslation();
  const titleId = useId();
  // Beim Öffnen der Seite gelesen: Das Asset, das man gerade ansieht, ändert die Reihe erst beim nächsten Besuch.
  const { me } = useRouteContext({ from: "/_app" });
  const [recent] = useState(() => readRecent(me.id));
  const shown = recent.filter((entry) => !project || entry.project === project);
  if (shown.length === 0) return null;

  return (
    <section aria-labelledby={titleId} className="mb-6 grid gap-2">
      <h2 id={titleId} className="font-medium text-sm">
        {t("library.recent.title")}
      </h2>
      <ul className="flex gap-3 overflow-x-auto pb-1">
        {shown.map((entry) => (
          <li key={`${entry.project}/${entry.slug}`} className="w-32 shrink-0">
            <Link
              to="/p/$project/a/$asset"
              params={{ project: entry.project, asset: entry.slug }}
              className="grid gap-1 rounded-lg outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
            >
              <span className="overflow-hidden rounded-lg border">
                <Thumbnail sha256={entry.thumbnailSha256 ?? null} type={entry.type} />
              </span>
              <span className="line-clamp-2 break-words font-medium text-xs">{entry.name}</span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}
