import type { Asset } from "@quirkfish/kiste-api";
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

/** Remembers the opened asset for "Recently viewed" in the library (`lib/recent.ts`). */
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
          // A set has no detail page but its own page; `?v=` (e.g. from a comment) becomes the candidate.
          <Navigate
            to="/p/$project/sets/$set"
            params={{ project: asset.projectSlug, set: asset.slug }}
            search={{ c: v, size: undefined }}
            replace
          />
        ) : (
          // With `key`: when switching to another asset (link, back button) the page starts over; a started comment or an
          // open dialog belongs to the previous asset.
          <>
            <Remembered asset={asset} />
            <AssetDetail
              key={asset.id}
              asset={asset}
              requested={v}
              tab={shownTab(search)}
              thread={search.thread}
              onTabChange={(tab) =>
                // "Details" is the default and not kept in the URL; a jump to a thread belongs to "Comments".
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
