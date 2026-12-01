import type * as React from "react";
import { cn } from "@/lib/utils";

/** Loading placeholder: a tint of the text colour so it is visible on every surface (sidebar, workspace, card). */
function Skeleton({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="skeleton"
      className={cn("animate-pulse rounded-button bg-foreground/8", className)}
      {...props}
    />
  );
}

export { Skeleton };
