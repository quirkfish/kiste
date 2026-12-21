import { seed, setupAdmin } from "./data.ts";
import { expect, test } from "./fixtures.ts";

// Storage usage (ADR 0036): the admin page with the total and the sortable project table, and the numbers in a
// project's settings.

const bytes = (n: number) => new Blob([new Uint8Array(n)], { type: "application/octet-stream" });

test("admin storage page: total, projects sorted by size, the shared-files note; project settings show the project", async ({
  page,
  baseURL,
}) => {
  await setupAdmin(page);
  const data = seed(baseURL);
  await data.createProject("Small Crate");
  await data.createProject("Big Crate");
  await data.createFile("small-crate", "Pebble", { path: "pebble.bin", data: bytes(100) });
  await data.createFile("big-crate", "Boulder", { path: "boulder.bin", data: bytes(3 * 1024) });

  await page.goto("/admin/storage");
  await expect(page.getByRole("heading", { name: "Storage", level: 1 })).toBeVisible();
  const total = page.getByRole("region", { name: "Total" });
  await expect(total.getByText("Data directory")).toBeVisible();
  await expect(total.getByText("3.1 KB")).toBeVisible();
  const projects = page.getByRole("region", { name: "Projects" });
  await expect(projects.getByText(/counts in each of them/)).toBeVisible();
  const names = () => projects.getByRole("rowheader").allInnerTexts();
  // Largest first by default.
  await expect.poll(names).toEqual(["Big Crate", "Small Crate"]);
  const inUse = projects.getByRole("columnheader", { name: "In use" });
  await expect(inUse).toHaveAttribute("aria-sort", "descending");
  await inUse.getByRole("button").focus();
  await page.keyboard.press("Enter");
  await expect(inUse).toHaveAttribute("aria-sort", "ascending");
  await expect.poll(names).toEqual(["Small Crate", "Big Crate"]);

  await page.goto("/p/big-crate/settings");
  const section = page.getByRole("region", { name: "Storage" });
  await expect(section.getByText("3 KB")).toBeVisible();
});
