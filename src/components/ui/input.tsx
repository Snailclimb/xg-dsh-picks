import type { ComponentProps } from "react";
import { cn } from "@/lib/utils";

// Adapted from the shadcn/ui New York Input registry component.
export function Input({ className, type, ...props }: ComponentProps<"input">) {
  return (
    <input
      type={type}
      data-slot="input"
      className={cn("min-h-11 w-full min-w-0 rounded-[var(--control-radius)] border-[length:var(--hairline)] border-control-border bg-surface px-3 text-[length:var(--font-body-size)] placeholder:text-muted-foreground", className)}
      {...props}
    />
  );
}
