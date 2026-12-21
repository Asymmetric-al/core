"use client";

import { Dialog as SheetPrimitive } from "@base-ui/react/dialog";
import { XIcon } from "lucide-react";
import * as React from "react";

import { cn } from "@asym/ui/lib/utils";

import { Button } from "./button";
import {
  holdTabOnPendingFocusGuard,
  mergeBaseUIClassName,
} from "../../lib/base-ui";

function Sheet({ ...props }: SheetPrimitive.Root.Props) {
  return <SheetPrimitive.Root data-slot="sheet" {...props} />;
}

function SheetTrigger({ ...props }: SheetPrimitive.Trigger.Props) {
  return <SheetPrimitive.Trigger data-slot="sheet-trigger" {...props} />;
}

function SheetClose({ ...props }: SheetPrimitive.Close.Props) {
  return <SheetPrimitive.Close data-slot="sheet-close" {...props} />;
}

function SheetPortal({ onKeyDown, ...props }: SheetPrimitive.Portal.Props) {
  return (
    <SheetPrimitive.Portal
      data-slot="sheet-portal"
      onKeyDown={(event) => {
        onKeyDown?.(event);
        holdTabOnPendingFocusGuard(event);
      }}
      {...props}
    />
  );
}

function SheetOverlay({ className, ...props }: SheetPrimitive.Backdrop.Props) {
  return (
    <SheetPrimitive.Backdrop
      data-slot="sheet-overlay"
      className={mergeBaseUIClassName(
        "absolute inset-0 z-50 min-h-dvh bg-black/50 data-open:animate-in data-closed:animate-out data-open:fade-in-0 data-closed:fade-out-0 duration-[var(--duration-drawer)]",
        className,
      )}
      {...props}
    />
  );
}

function SheetContent({
  className,
  children,
  side = "right",
  showCloseButton = true,
  nestedDialogScrim = false,
  ...props
}: SheetPrimitive.Popup.Props & {
  side?: "top" | "right" | "bottom" | "left";
  showCloseButton?: boolean;
  /**
   * Dim the sheet while a dialog opened from it is open. Base UI draws no
   * backdrop for a nested dialog, so without this the confirmation reads as
   * part of the record behind it.
   */
  nestedDialogScrim?: boolean;
}) {
  return (
    <SheetPortal>
      <SheetOverlay />
      <SheetPrimitive.Popup
        data-slot="sheet-content"
        className={mergeBaseUIClassName(
          cn(
            "fixed z-50 flex flex-col gap-4 bg-background shadow-lg [animation-timing-function:var(--ease-out-soft)] data-open:animate-in data-closed:animate-out data-open:duration-[var(--duration-drawer)] data-closed:duration-[var(--duration-micro)]",
            side === "right" &&
              "inset-y-0 right-0 h-full w-3/4 border-l data-closed:slide-out-to-right data-open:slide-in-from-right sm:max-w-sm",
            side === "left" &&
              "inset-y-0 left-0 h-full w-3/4 border-r data-closed:slide-out-to-left data-open:slide-in-from-left sm:max-w-sm",
            side === "top" &&
              "inset-x-0 top-0 h-auto border-b data-closed:slide-out-to-top data-open:slide-in-from-top",
            side === "bottom" &&
              "inset-x-0 bottom-0 h-auto border-t data-closed:slide-out-to-bottom data-open:slide-in-from-bottom",
          ),
          className,
        )}
        {...props}
      >
        {children}
        {showCloseButton && (
          <SheetPrimitive.Close
            render={
              <Button variant="ghost" size="icon-sm">
                <XIcon className="size-4" aria-hidden="true" />
                <span className="sr-only">Close</span>
              </Button>
            }
            className="absolute top-3 right-3"
          />
        )}
        {nestedDialogScrim ? (
          // Base UI marks the sheet data-nested-dialog-open while the nested
          // dialog is open. One pixel past the panel so its border dims too;
          // matches the page backdrop.
          <div
            aria-hidden="true"
            data-slot="sheet-nested-dialog-scrim"
            className="absolute -inset-px z-50 hidden bg-black/50 in-data-nested-dialog-open:block"
          />
        ) : null}
      </SheetPrimitive.Popup>
    </SheetPortal>
  );
}

function SheetHeader({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="sheet-header"
      className={cn("flex flex-col gap-1.5 p-4", className)}
      {...props}
    />
  );
}

function SheetFooter({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="sheet-footer"
      className={cn("mt-auto flex flex-col gap-2 p-4", className)}
      {...props}
    />
  );
}

function SheetTitle({ className, ...props }: SheetPrimitive.Title.Props) {
  return (
    <SheetPrimitive.Title
      data-slot="sheet-title"
      className={mergeBaseUIClassName(
        "font-semibold text-foreground",
        className,
      )}
      {...props}
    />
  );
}

function SheetDescription({
  className,
  ...props
}: SheetPrimitive.Description.Props) {
  return (
    <SheetPrimitive.Description
      data-slot="sheet-description"
      className={mergeBaseUIClassName(
        "text-sm text-muted-foreground",
        className,
      )}
      {...props}
    />
  );
}

export {
  Sheet,
  SheetTrigger,
  SheetClose,
  SheetContent,
  SheetHeader,
  SheetFooter,
  SheetTitle,
  SheetDescription,
};
