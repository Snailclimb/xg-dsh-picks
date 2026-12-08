"use client";

import type { ComponentProps } from "react";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import CircleX from "kubai-icons-react/icons/circle-x";
import { Button } from "./button";
import { cn } from "@/lib/utils";

// Adapted from the shadcn/ui New York Dialog registry component.
export const Dialog = DialogPrimitive.Root;
export const DialogTrigger = DialogPrimitive.Trigger;
export const DialogTitle = DialogPrimitive.Title;
export const DialogDescription = DialogPrimitive.Description;

export function DialogContent({
  children, className, ...props
}: ComponentProps<typeof DialogPrimitive.Content>) {
  return (
    <DialogPrimitive.Portal>
      <DialogPrimitive.Overlay className="dialog-overlay" />
      <DialogPrimitive.Content
        data-slot="dialog-content"
        className={cn("dialog-panel", className)}
        {...props}
      >
        <DialogPrimitive.Close asChild>
          <Button className="dialog-close" variant="ghost" size="icon" aria-label="关闭">
            <CircleX size={18} variant="soft" trigger="parent" />
          </Button>
        </DialogPrimitive.Close>
        {children}
      </DialogPrimitive.Content>
    </DialogPrimitive.Portal>
  );
}
