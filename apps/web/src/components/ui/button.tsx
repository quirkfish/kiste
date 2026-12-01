import { cva, type VariantProps } from "class-variance-authority";
import { Slot } from "radix-ui";
import type * as React from "react";
import { cn } from "@/lib/utils";

/**
 * The key per ADR 0029: a surface with an edge (`shadow-edge`) that gives 2 px when pressed (`press`, 80 ms). Below
 * `lg` every button is at least 44 px (ADR 0015), at every size. The focus ring is fully opaque (≥ 3:1).
 * `ghost` and `link` have no edge and do not give.
 */
const buttonVariants = cva(
  "group/button inline-flex shrink-0 items-center justify-center rounded-button border border-transparent bg-clip-padding text-sm font-semibold whitespace-nowrap outline-none select-none max-lg:min-h-11 max-lg:min-w-11 focus-visible:ring-3 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-3 aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
  {
    variants: {
      variant: {
        default:
          "press bg-primary text-primary-foreground shadow-edge [--tw-shadow-color:color-mix(in_oklab,var(--primary)_56%,black)] hover:bg-primary/90",
        outline:
          "press border-border bg-card shadow-edge hover:bg-accent hover:text-foreground aria-expanded:bg-accent aria-expanded:text-foreground",
        secondary:
          "press bg-secondary text-secondary-foreground shadow-edge hover:bg-[color-mix(in_oklch,var(--secondary),var(--foreground)_5%)] aria-expanded:bg-secondary aria-expanded:text-secondary-foreground",
        ghost:
          "transition-colors duration-80 hover:bg-accent hover:text-foreground aria-expanded:bg-accent aria-expanded:text-foreground",
        destructive:
          "press bg-destructive/10 text-destructive shadow-edge hover:bg-destructive/12 dark:bg-destructive/15 dark:hover:bg-destructive/20",
        link: "text-primary underline-offset-4 hover:underline",
        // The primary button of project pages: only inside an element with `data-crate` (project colour, ADR 0029,
        // section 3); without a project colour it looks like `default`. Focus is an outline in `foreground` with a
        // 2 px offset: it sits on the ground, not on the project colour (`ring` would barely show on cobalt).
        crate:
          "press bg-[var(--crate,var(--primary))] text-[var(--crate-ink,var(--primary-foreground))] shadow-edge [--tw-shadow-color:color-mix(in_oklab,var(--crate,var(--primary))_56%,black)] hover:bg-[color-mix(in_oklab,var(--crate,var(--primary))_90%,var(--foreground))] focus-visible:ring-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-foreground focus-visible:outline-solid",
      },
      size: {
        default:
          "h-9 gap-1.5 px-3 has-data-[icon=inline-end]:pr-2.5 has-data-[icon=inline-start]:pl-2.5",
        xs: "h-7 gap-1 rounded-button-sm px-2 text-xs has-data-[icon=inline-end]:pr-1.5 has-data-[icon=inline-start]:pl-1.5 [&_svg:not([class*='size-'])]:size-3",
        sm: "h-8 gap-1 rounded-button-sm px-2.5 text-[0.8rem] has-data-[icon=inline-end]:pr-1.5 has-data-[icon=inline-start]:pl-1.5 [&_svg:not([class*='size-'])]:size-3.5",
        lg: "h-11 gap-1.5 px-4 has-data-[icon=inline-end]:pr-3 has-data-[icon=inline-start]:pl-3",
        icon: "size-9",
        "icon-xs": "size-7 rounded-button-sm [&_svg:not([class*='size-'])]:size-3",
        "icon-sm": "size-8 rounded-button-sm",
        "icon-lg": "size-11",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  },
);

function Button({
  className,
  variant = "default",
  size = "default",
  asChild = false,
  ...props
}: React.ComponentProps<"button"> &
  VariantProps<typeof buttonVariants> & {
    asChild?: boolean;
  }) {
  const Comp = asChild ? Slot.Root : "button";

  return (
    <Comp
      data-slot="button"
      data-variant={variant}
      data-size={size}
      className={cn(buttonVariants({ variant, size, className }))}
      {...props}
    />
  );
}

export { Button, buttonVariants };
