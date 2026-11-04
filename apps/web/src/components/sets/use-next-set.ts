import { useQueryClient } from "@tanstack/react-query";
import { useRouter } from "@tanstack/react-router";
import { inboxQuery } from "@/api";
import { heldActions } from "@/components/sets/held";
import { decidingSetIds } from "@/lib/held-actions";
import { nextOpenSet } from "@/lib/inbox";

/**
 * Nach einer Entscheidung (`actionId`, die zurückgehaltene Aktion) weiter: zum nächsten Set, das auf ein Urteil wartet
 * (`nextOpenSet`, zuerst im selben Projekt), sonst in den Eingang. Sets, über die gerade eine Entscheidung zurückgehalten
 * wird, kennt der Server noch als wartend; sie fallen heraus, das eben entschiedene auch. Dafür fragt es erst den Eingang;
 * wurde die Aktion inzwischen zurückgenommen oder ersetzt, oder ist man schon woanders, bleibt man, wo man ist.
 * ponytail: Nur die erste Seite des Eingangs zählt; steht das nächste Set weiter hinten, geht es in den Eingang, und dort
 * steht es auch.
 */
export function useGoToNextSet(set: { id: string; projectSlug: string }) {
  const queryClient = useQueryClient();
  const router = useRouter();
  return async (actionId: number) => {
    const from = router.state.location.href;
    const entries = await queryClient
      .fetchInfiniteQuery(inboxQuery("me"))
      .then((inbox) => inbox.pages.flatMap((page) => page.items))
      .catch(() => []);
    const actions = heldActions.getSnapshot();
    if (!actions.some((action) => action.id === actionId)) return;
    if (router.state.location.href !== from) return;
    const next = nextOpenSet(entries, set, decidingSetIds(actions));
    await (next
      ? router.navigate({
          to: "/p/$project/sets/$set",
          params: { project: next.projectSlug, set: next.slug },
          search: { c: undefined, size: undefined },
        })
      : router.navigate({ to: "/", search: {} }));
  };
}
