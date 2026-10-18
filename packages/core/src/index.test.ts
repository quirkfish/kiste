import { expect, test } from "vitest";
import { PRODUCT_NAME } from "./index.ts";

test("Produktname", () => {
  expect(PRODUCT_NAME).toBe("Kiste");
});
