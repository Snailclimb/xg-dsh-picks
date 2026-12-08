import type { ComponentProps } from "react";
import { Slot } from "@radix-ui/react-slot";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "@/lib/utils";

// Adapted from the shadcn/ui New York Button registry component.
const buttonVariants = cva(
  "inline-flex shrink-0 items-center justify-center gap-1.5 rounded-[var(--control-radius)] text-[length:var(--font-body-size)] font-semibold disabled:pointer-events-none disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0",
  {
    variants: {
      variant: {
        default: "bg-primary text-on-primary hover:bg-primary-hover",
        outline: "border-[length:var(--hairline)] border-control-border bg-surface hover:bg-hover",
        ghost: "hover:bg-hover",
        link: "text-accent hover:underline underline-offset-4",
      },
      size: { default: "min-h-11 px-3.5", icon: "size-11" },
    },
    defaultVariants: { variant: "default", size: "default" },
  },
);

export function Button({
  className, variant, size, asChild, type, waiting, children, ...props
}: ComponentProps<"button"> & VariantProps<typeof buttonVariants> & { asChild?: boolean; waiting?: boolean }) {
  const Component = asChild ? Slot : "button";
  return (
    <Component
      type={asChild ? undefined : type ?? "button"}
      data-slot="button"
      aria-busy={waiting || undefined}
      className={cn(buttonVariants({ variant, size }), waiting && !asChild && "button-waiting", className)}
      {...props}
    >{asChild || !waiting ? children : <>
      <span className="button-waiting-label">{children}</span>
      <span className="waiting-indicator" aria-hidden="true" />
    </>}</Component>
  );
}
