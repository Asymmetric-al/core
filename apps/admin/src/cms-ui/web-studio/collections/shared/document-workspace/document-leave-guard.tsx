"use client";

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@asym/ui/components/shadcn/alert-dialog";
import {
  useFormModified,
  useRouter,
  useRouteTransition,
  useTranslation,
} from "@payloadcms/ui";
import { useEffect, useState } from "react";

import { runDetached } from "../../../../../../lib/detached";

function addressOutsideThisPage(event: MouseEvent): string | null {
  if (
    event.button !== 0 ||
    event.altKey ||
    event.ctrlKey ||
    event.metaKey ||
    event.shiftKey
  ) {
    return null;
  }

  const link =
    event.target instanceof Element ? event.target.closest("a[href]") : null;

  if (
    !(link instanceof HTMLAnchorElement) ||
    link.target === "_blank" ||
    link.hasAttribute("download") ||
    !/^https?:$/.test(link.protocol)
  ) {
    return null;
  }

  const here = window.location;

  return link.origin === here.origin &&
    link.pathname === here.pathname &&
    link.search === here.search
    ? null
    : link.href;
}

export function DocumentLeaveGuard() {
  const modified = useFormModified();
  const router = useRouter();
  const { startRouteTransition } = useRouteTransition();
  const { t } = useTranslation();
  const [address, setAddress] = useState<string | null>(null);

  useEffect(() => {
    if (!modified) {
      return () => undefined;
    }

    const askBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
    };

    const askBeforeLink = (event: MouseEvent) => {
      const next = addressOutsideThisPage(event);

      if (next) {
        event.preventDefault();
        event.stopImmediatePropagation();
        setAddress(next);
      }
    };

    window.addEventListener("beforeunload", askBeforeUnload);
    window.addEventListener("click", askBeforeLink, { capture: true });

    return () => {
      window.removeEventListener("beforeunload", askBeforeUnload);
      window.removeEventListener("click", askBeforeLink, { capture: true });
    };
  }, [modified]);

  return (
    <AlertDialog
      open={address !== null}
      onOpenChange={(open) => {
        if (!open) {
          setAddress(null);
        }
      }}
    >
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{t("general:leaveWithoutSaving")}</AlertDialogTitle>
          <AlertDialogDescription>
            {t("general:changesNotSaved")}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>{t("general:stayOnThisPage")}</AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            onClick={() => {
              setAddress(null);

              if (address) {
                runDetached(startRouteTransition(() => router.push(address)));
              }
            }}
          >
            {t("general:leaveAnyway")}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
