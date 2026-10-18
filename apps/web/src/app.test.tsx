import "./i18n";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, createRouter, RouterProvider } from "@tanstack/react-router";
import { render, screen } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import { routeTree } from "./routeTree.gen";

test("Startseite zeigt die Server-Version", async () => {
  window.scrollTo = vi.fn(); // jsdom kennt kein scrollTo, der Router ruft es auf
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json({ status: "ok", version: "1.2.3" })),
  );
  const router = createRouter({ routeTree, history: createMemoryHistory() });

  render(
    <QueryClientProvider client={new QueryClient()}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );

  expect(await screen.findByText(/1\.2\.3/)).toBeTruthy();
  const [request] = vi.mocked(fetch).mock.calls[0] ?? [];
  expect((request as Request).url).toMatch(/\/api\/v1\/health$/);
});
