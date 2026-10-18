import { cn } from "cn";
import type * as React from "react";

function Badge({ className, ...props }: React.ComponentProps<"span">) {
  return (
    <span
      data-slot="badge"
      className={cn(
        "inline-flex shrink-0 items-center rounded-md bg-muted px-1.5 py-0.5 text-muted-foreground text-xs",
        className,
      )}
      {...props}
    />
  );
}

export { Badge };
