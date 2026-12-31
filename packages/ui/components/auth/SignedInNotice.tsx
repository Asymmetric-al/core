"use client";

import {
  readSessionUser,
  signOutClientSession,
} from "@asym/auth/client-session";
import { signedInNoticeCookie } from "@asym/auth/sign-in-ask";
import { useEffect } from "react";
import { toast } from "sonner";

import { runDetached } from "../../lib/detached";

const TOAST_ID = "signed-in-as";

function arrivalMark(): string | undefined {
  const names = new Set(
    document.cookie.split("; ").map((cookie) => cookie.split("=", 1)[0]),
  );

  return [true, false]
    .map((secure) => signedInNoticeCookie(secure))
    .find((name) => names.has(name));
}

function forgetArrival(name: string) {
  const secure = location.protocol === "https:" ? "; Secure" : "";
  // oxlint-disable-next-line unicorn/no-document-cookie -- Next.js supports Safari 16.4 and Firefox 111, which have no Cookie Store API (AL-2671)
  document.cookie = `${name}=; Path=/; Max-Age=0; SameSite=Lax${secure}`;
}

function sayWhoIsSignedIn(email: string) {
  toast.info(`You’re signed in as ${email}.`, {
    id: TOAST_ID,
    duration: Infinity,
    classNames: {
      toast: "flex-wrap!",
      content: "basis-4/5!",
      actionButton: "ml-0!",
    },
    cancel: { label: "Close", onClick: () => undefined },
    action: {
      label: "Not you? Sign out",
      onClick: (event) => {
        event.preventDefault();
        runDetached(
          signOutClientSession({
            notify: (message) => {
              toast.error(message);
            },
          }),
        );
      },
    },
  });
}

export function SignedInNotice() {
  useEffect(() => {
    const mark = arrivalMark();
    let isShown = true;

    const sayOnce = async (name: string) => {
      const user = await readSessionUser().catch(() => null);

      if (isShown && user?.email) {
        sayWhoIsSignedIn(user.email);
        forgetArrival(name);
      }
    };

    if (mark !== undefined) {
      runDetached(sayOnce(mark));
    }

    return () => {
      isShown = false;
    };
  }, []);

  return null;
}
