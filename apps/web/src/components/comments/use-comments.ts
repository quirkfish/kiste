// Comment mutations. Every place that changes something has its own mutation so the error shows up where the person
// expects it; afterwards comments, asset, list and search reload.
import { unwrap } from "@quirkfish/kiste-api";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { client, refreshAfterComment } from "@/api";
import type { Anchor } from "@/lib/pins";

/** Refresh after every outcome: even after an error something may have changed (deleted, resolved). */
function useRefresh() {
  const queryClient = useQueryClient();
  return () => refreshAfterComment(queryClient);
}

/**
 * New root comment on a version (`version`), optionally with a place in it (`anchor`, F-53), or a reply to a root
 * comment (`parentId`).
 */
export function useCreateComment(assetId: string) {
  return useMutation({
    mutationFn: async (input: {
      body: string;
      version?: number;
      parentId?: string;
      anchor?: Anchor;
    }) =>
      unwrap(
        await client.api.POST("/assets/{id}/comments", {
          params: { path: { id: assetId } },
          body: input,
        }),
      ),
    onSettled: useRefresh(),
  });
}

/** Edit a comment's text. */
export function useUpdateComment(id: string) {
  return useMutation({
    mutationFn: async (body: string) =>
      unwrap(
        await client.api.PATCH("/comments/{id}", { params: { path: { id } }, body: { body } }),
      ),
    onSettled: useRefresh(),
  });
}

/**
 * Delete a comment. `onDone` runs right after success: the refresh unmounts the component, and callbacks passed to
 * `mutate` would no longer arrive.
 */
export function useDeleteComment(id: string, onDone?: () => void) {
  return useMutation({
    mutationFn: async () =>
      unwrap(await client.api.DELETE("/comments/{id}", { params: { path: { id } } })),
    onSuccess: () => onDone?.(),
    onSettled: useRefresh(),
  });
}

/** Resolve a root comment, optionally with the number of the version that fixes it; `onDone` as in `useDeleteComment`. */
export function useResolveComment(id: string, onDone?: () => void) {
  return useMutation({
    mutationFn: async (version?: number) =>
      unwrap(
        await client.api.POST("/comments/{id}/resolve", {
          params: { path: { id } },
          body: { version },
        }),
      ),
    onSuccess: () => onDone?.(),
    onSettled: useRefresh(),
  });
}

/** Reopen a resolved root comment; `onDone` as in `useDeleteComment`. */
export function useReopenComment(id: string, onDone?: () => void) {
  return useMutation({
    mutationFn: async () =>
      unwrap(await client.api.POST("/comments/{id}/reopen", { params: { path: { id } } })),
    onSuccess: () => onDone?.(),
    onSettled: useRefresh(),
  });
}
