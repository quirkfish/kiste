import type { Asset } from "@kiste/api";
import { createFileRoute, Navigate } from "@tanstack/react-router";
import { useEffect } from "react";
import { AssetDetail } from "@/components/asset-detail/asset-detail";
import { AssetLoader } from "@/components/asset-detail/asset-loader";
import { parseVersionSearch, shownTab } from "@/lib/asset-version";
import { rememberAsset } from "@/lib/recent";

export const Route = createFileRoute("/_app/p/$project/a/$asset")({
  validateSearch: parseVersionSearch,
  component: AssetPage,
});

/** Merkt sich das geöffnete Asset für „Zuletzt angesehen“ in der Bibliothek (`lib/recent.ts`). */
function Remembered({ asset }: { asset: Asset }) {
  const { me } = Route.useRouteContext();
  useEffect(() => rememberAsset(me.id, asset), [me.id, asset]);
  return null;
}

function AssetPage() {
  const { project, asset: slug } = Route.useParams();
  const search = Route.useSearch();
  const { v } = search;
  const navigate = Route.useNavigate();
  return (
    <AssetLoader project={project} slug={slug}>
      {(asset) =>
        asset.kind === "candidate_set" ? (
          // Ein Set hat keine Detailseite, sondern seine eigene Seite; `?v=` (z. B. aus einem Kommentar) wird zum Kandidaten.
          <Navigate
            to="/p/$project/sets/$set"
            params={{ project: asset.projectSlug, set: asset.slug }}
            search={{ c: v, size: undefined }}
            replace
          />
        ) : (
          // Mit `key`: Beim Wechsel zu einem anderen Asset (Link, Zurück-Taste) beginnt die Seite neu; ein angefangener
          // Kommentar oder ein offener Dialog gehört zum Asset davor.
          <>
            <Remembered asset={asset} />
            <AssetDetail
              key={asset.id}
              asset={asset}
              requested={v}
              tab={shownTab(search)}
              thread={search.thread}
              onTabChange={(tab) =>
                // „Details“ ist der Standard und steht nicht in der Adresse; ein Sprung zu einem Thread gehört zu „Kommentare“.
                void navigate({
                  search: (prev) => ({
                    ...prev,
                    tab: tab === "details" ? undefined : tab,
                    thread: tab === "comments" ? prev.thread : undefined,
                  }),
                  replace: true,
                })
              }
            />
          </>
        )
      }
    </AssetLoader>
  );
}
