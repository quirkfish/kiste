import { RouterContextProvider } from "@tanstack/react-router";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, expect, test } from "vitest";
import { InGameBadge } from "./components/asset-badges";
import { AssetCard } from "./components/asset-card";
import { createAppRouter } from "./router";
import { hit } from "./test-utils";

afterEach(cleanup);

/** Every render of the card reads the hit's `name`; that way the test counts its renders without looking into React. */
function counted(name: string) {
  const reads = { name: 0 };
  const asset = hit("moonbase", name);
  const proxy = new Proxy(asset, {
    get(target, key) {
      if (key === "name") reads.name++;
      return Reflect.get(target, key);
    },
  });
  return { asset: proxy, reads };
}

test("AssetCard does not re-render when the list around it re-renders and its data stays the same", () => {
  const { router } = createAppRouter();
  const first = counted("Hull");
  const second = counted("Anchor");

  function List() {
    const [ticks, setTicks] = useState(0);
    const [swapped, setSwapped] = useState(false);
    return (
      <>
        <button type="button" onClick={() => setTicks(ticks + 1)}>
          reload {ticks}
        </button>
        <button type="button" onClick={() => setSwapped(true)}>
          swap
        </button>
        <ul>
          <AssetCard hit={swapped ? second.asset : first.asset} projectName="Moonbase" />
        </ul>
      </>
    );
  }
  render(
    <RouterContextProvider router={router}>
      <List />
    </RouterContextProvider>,
  );
  expect(screen.getByRole("link", { name: "Hull" })).toBeTruthy();
  const initial = first.reads.name;
  expect(initial).toBeGreaterThan(0);

  // The list re-renders three times (say, because more pages load); the card stays untouched.
  for (let i = 0; i < 3; i++) fireEvent.click(screen.getByRole("button", { name: /reload/ }));
  expect(screen.getByRole("button", { name: "reload 3" })).toBeTruthy();
  expect(first.reads.name).toBe(initial);

  // When the data changes (a different object), it re-renders.
  fireEvent.click(screen.getByRole("button", { name: "swap" }));
  expect(screen.getByRole("link", { name: "Anchor" })).toBeTruthy();
  expect(second.reads.name).toBeGreaterThan(0);
});

test("InGameBadge: if any consumer lags behind, the badge says “Game uses …”", () => {
  const badge = (versions: number[]) => {
    const { container, unmount } = render(
      <InGameBadge usage={{ state: "in_game", versions, modified: false }} currentVersion={3} />,
    );
    const text = container.textContent;
    unmount();
    return text;
  };
  // One game on v3, one on v2: not “In the game” but both versions.
  expect(badge([2, 3])).toBe("Game uses v2, v3");
  expect(badge([3])).toBe("In the game");
  expect(badge([1])).toBe("Game uses v1");
});
