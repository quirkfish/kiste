import { RouterContextProvider } from "@tanstack/react-router";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, expect, test } from "vitest";
import { InGameBadge } from "./components/asset-badges";
import { AssetCard } from "./components/asset-card";
import { createAppRouter } from "./router";
import { hit } from "./test-utils";

afterEach(cleanup);

/** Jedes Rendern der Karte liest `name` des Treffers; so zählt der Test ihre Renders, ohne in React hineinzusehen. */
function counted(name: string) {
  const reads = { name: 0 };
  const asset = hit("space-boys", name);
  const proxy = new Proxy(asset, {
    get(target, key) {
      if (key === "name") reads.name++;
      return Reflect.get(target, key);
    },
  });
  return { asset: proxy, reads };
}

test("AssetCard rendert nicht neu, wenn die Liste um sie herum neu rendert und ihre Daten gleich bleiben", () => {
  const { router } = createAppRouter();
  const first = counted("Hull");
  const second = counted("Anchor");

  function List() {
    const [ticks, setTicks] = useState(0);
    const [swapped, setSwapped] = useState(false);
    return (
      <>
        <button type="button" onClick={() => setTicks(ticks + 1)}>
          nachladen {ticks}
        </button>
        <button type="button" onClick={() => setSwapped(true)}>
          austauschen
        </button>
        <ul>
          <AssetCard hit={swapped ? second.asset : first.asset} projectName="Space Boys" />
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

  // Die Liste rendert dreimal neu (etwa weil weitere Seiten geladen werden); die Karte bleibt unberührt.
  for (let i = 0; i < 3; i++) fireEvent.click(screen.getByRole("button", { name: /nachladen/ }));
  expect(screen.getByRole("button", { name: "nachladen 3" })).toBeTruthy();
  expect(first.reads.name).toBe(initial);

  // Ändern sich die Daten (anderes Objekt), rendert sie neu.
  fireEvent.click(screen.getByRole("button", { name: "austauschen" }));
  expect(screen.getByRole("link", { name: "Anchor" })).toBeTruthy();
  expect(second.reads.name).toBeGreaterThan(0);
});

test("InGameBadge: liegt irgendein Verbraucher zurück, sagt die Marke „Spiel nutzt …“ (#379)", () => {
  const badge = (versions: number[]) => {
    const { container, unmount } = render(
      <InGameBadge usage={{ state: "in_game", versions, modified: false }} currentVersion={3} />,
    );
    const text = container.textContent;
    unmount();
    return text;
  };
  // Ein Spiel auf v3, eines auf v2: nicht „Im Spiel“, sondern beide Versionen.
  expect(badge([2, 3])).toBe("Game uses v2, v3");
  expect(badge([3])).toBe("In the game");
  expect(badge([1])).toBe("Game uses v1");
});
