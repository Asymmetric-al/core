"use client";

import * as React from "react";

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "../shadcn/alert-dialog";
import { Button } from "../shadcn/button";

interface HeldLink {
  readonly link: HTMLAnchorElement;
  readonly href: string;
}

/** The link a plain left click would follow to another in-app page. */
function inAppLink(event: MouseEvent): HeldLink | null {
  if (
    event.defaultPrevented ||
    event.button !== 0 ||
    event.metaKey ||
    event.ctrlKey ||
    event.shiftKey ||
    event.altKey
  ) {
    return null;
  }

  const link =
    event.target instanceof Element ? event.target.closest("a[href]") : null;

  if (
    !(link instanceof HTMLAnchorElement) ||
    link.target === "_blank" ||
    link.hasAttribute("download")
  ) {
    return null;
  }

  const url = new URL(link.href, window.location.href);
  const here = window.location;

  if (url.origin !== here.origin) {
    return null;
  }

  if (url.pathname === here.pathname && url.search === here.search) {
    return null;
  }

  return { link, href: `${url.pathname}${url.search}${url.hash}` };
}

/**
 * Asks before an in-app link would leave unsaved changes behind. Next.js
 * links skip navigation once a click is prevented, so the click is held here
 * and the same link is followed again if the person chooses to leave.
 */
export function UnsavedChangesGuard({
  when,
  description = "Your changes haven’t been saved and will be lost.",
  follow,
  onSave,
  onDiscard,
}: {
  when: boolean;
  description?: string;
  follow: (href: string) => void;
  onSave?: () => Promise<boolean>;
  onDiscard?: () => void;
}) {
  const [held, setHeld] = React.useState<HeldLink | null>(null);
  const [saving, setSaving] = React.useState(false);
  const leaving = React.useRef(false);
  const leavesAfterSave = React.useRef(false);

  React.useEffect((): (() => void) | undefined => {
    if (!when) {
      return undefined;
    }

    const holdNavigation = (event: MouseEvent) => {
      if (leaving.current) {
        return;
      }

      const next = inAppLink(event);

      if (!next) {
        return;
      }

      event.preventDefault();
      setHeld(next);
    };

    document.addEventListener("click", holdNavigation, true);

    return () => document.removeEventListener("click", holdNavigation, true);
  }, [when]);

  const stay = () => {
    leavesAfterSave.current = false;
    setHeld(null);
  };

  const leave = () => {
    stay();

    if (!held) {
      return;
    }

    if (!held.link.isConnected) {
      follow(held.href);

      return;
    }

    leaving.current = true;
    held.link.click();
    leaving.current = false;
  };

  const saveAndLeave = async (save: () => Promise<boolean>) => {
    let saved = false;
    leavesAfterSave.current = true;
    setSaving(true);

    try {
      saved = await save();
    } finally {
      setSaving(false);

      if (leavesAfterSave.current) {
        (saved ? leave : stay)();
      }
    }
  };

  return (
    <AlertDialog
      open={held !== null}
      onOpenChange={(open) => {
        if (!open) {
          stay();
        }
      }}
    >
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>
            {onSave ? "Save your changes?" : "Leave without saving?"}
          </AlertDialogTitle>
          <AlertDialogDescription>{description}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Keep editing</AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            disabled={saving}
            onClick={() => {
              onDiscard?.();
              leave();
            }}
          >
            {onSave ? "Discard" : "Leave"}
          </AlertDialogAction>
          {onSave ? (
            <Button
              disabled={saving}
              focusableWhenDisabled
              onClick={() => {
                saveAndLeave(onSave).catch(globalThis.reportError);
              }}
            >
              {saving ? "Saving…" : "Save"}
            </Button>
          ) : null}
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
