import { createCn } from "cn/config";

/**
 * Merges classes (clsx + tailwind-merge), with the custom shapes and the edge from `index.css` (ADR 0029). Without this
 * configuration the merger does not know `rounded-button`, `rounded-button-sm` etc. as radii and keeps both (in CSS the
 * later rule in the file then wins, not the later class), and it would take `shadow-edge` for a shadow colour. All
 * building blocks import `cn` from here, never directly from the package.
 */
export const cn = createCn({
  extend: {
    theme: {
      radius: ["tile", "panel", "row", "button", "button-sm", "field", "pill"],
      shadow: ["edge"],
    },
  },
});
