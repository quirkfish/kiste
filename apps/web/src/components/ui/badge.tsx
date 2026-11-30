import type * as React from "react";
import { cn } from "@/lib/utils";

function Badge({ className, ...props }: React.ComponentProps<"span">) {
  return (
    <span
      data-slot="badge"
      className={cn(
        "inline-flex shrink-0 items-center gap-1 rounded-pill bg-secondary px-2.5 py-0.5 font-semibold text-muted-foreground text-xs",
        className,
      )}
      {...props}
    />
  );
}

export { Badge };
