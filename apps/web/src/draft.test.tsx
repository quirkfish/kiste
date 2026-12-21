// `useDraft`: text fields whose values live in the URL (library search and filters).
import { act, renderHook } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { useDraft } from "@/lib/hooks";

afterEach(() => vi.useRealTimers());

function setup() {
  vi.useFakeTimers();
  const commit = vi.fn();
  const view = renderHook(({ value }) => useDraft(value, commit, 300), {
    initialProps: { value: { q: "", from: "" } },
  });
  return { commit, draft: () => view.result.current };
}

test("edit applies after the pause, all fields together", () => {
  const { commit, draft } = setup();
  act(() => draft().edit({ q: "anchor" }));
  expect(commit).not.toHaveBeenCalled();
  act(() => vi.advanceTimersByTime(300));
  expect(commit).toHaveBeenCalledWith({ q: "anchor", from: "" });
});

test("holding a date cancels its pending value: only the other fields apply, the held one waits for flush (#54)", () => {
  const { commit, draft } = setup();
  // A plausible date is on its way …
  act(() => draft().edit({ from: "2026-01-01" }));
  act(() => draft().edit({ q: "anchor" }));
  // … and is being retyped: the timer must not apply the value that was just replaced.
  act(() => draft().hold({ from: "0002-01-01" }));
  expect(draft().draft).toEqual({ q: "anchor", from: "0002-01-01" });
  act(() => vi.advanceTimersByTime(300));
  expect(commit.mock.calls).toEqual([[{ q: "anchor", from: "" }]]);

  act(() => draft().flush());
  expect(commit.mock.calls.at(-1)).toEqual([{ q: "anchor", from: "0002-01-01" }]);
});

test("holding without a pending apply sends nothing", () => {
  const { commit, draft } = setup();
  act(() => draft().hold({ from: "0002" }));
  act(() => vi.advanceTimersByTime(1000));
  expect(commit).not.toHaveBeenCalled();
});
