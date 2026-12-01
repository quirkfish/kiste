// When a mutation may pause without a connection. The query client keeps TanStack Query's default,
// `networkMode: "online"`: offline, a mutation pauses and runs once the connection is back. The UI does not show the
// pause (`isPaused`); it would stay stuck in "running", and the request would go out later unnoticed.

/**
 * For mutations that must never pause offline: they send their request right away, fail without a connection with the
 * message `errors.network`, and nothing replays them once the connection is back. This applies to
 *
 * - (a) Decisions about content and status: approve, reject. Whoever decides should know whether it arrived, and a
 *   decision should not arrive minutes later when the situation is different. The actions on candidate sets (Fits, Take,
 *   Keep, None fits) are not mutations: they go out after a 5 s hold via `components/sets/held.ts` and report an error
 *   right away, with "Try again".
 * - (b) Mutations whose response carries a secret: token, invitation, reset and guest link. A paused create would only
 *   send its request long after the dialog closed; the secret in the response would be lost, yet still valid.
 * - (c) Actions from a dialog with confirmation that would otherwise run after it closed: revoking tokens, creating,
 *   editing, activating and deactivating agents. A cancelled dialog must not trigger anything anymore.
 *
 * Mutations one sends in passing and that may arrive once the connection is back are allowed to pause.
 *
 * Usage: `useMutation({ ...NEVER_PAUSE, mutationFn })`. New mutations of groups (a) to (c) use this constant, not
 * `networkMode` itself.
 */
export const NEVER_PAUSE = { networkMode: "always" } as const;
