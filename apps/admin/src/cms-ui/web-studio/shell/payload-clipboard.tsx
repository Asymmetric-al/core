"use client";

import {
  registerClientSessionCleanup,
  registerSessionChangeCleanup,
} from "@asym/auth/client-session";
import { useRoutePathname } from "@asym/auth/tenant-navigation";
import { Suspense, useEffect, useRef } from "react";

import { CLIPBOARD_RESET_COOKIE } from "../../../cms/clipboard-reset";

export const PAYLOAD_CLIPBOARD_KEY = "_payloadClipboard";

const ignoreStorageError = () => undefined;

export function clearPayloadClipboard(): void {
  try {
    globalThis.localStorage?.removeItem(PAYLOAD_CLIPBOARD_KEY);
  } catch {
    ignoreStorageError();
  }
}

function takeClipboardResetMark(): boolean {
  const marked = document.cookie
    .split(";")
    .some((pair) => pair.trim() === `${CLIPBOARD_RESET_COOKIE}=1`);

  if (marked) {
    const secure = location.protocol === "https:" ? "; Secure" : "";
    // oxlint-disable-next-line unicorn/no-document-cookie -- Next.js supports Safari 16.4 and Firefox 111, which have no Cookie Store API, and the reset mark must clear in the same task that reads it (AL-2728)
    document.cookie = `${CLIPBOARD_RESET_COOKIE}=; Path=/; Max-Age=0; SameSite=Lax${secure}`;
  }

  return marked;
}

export function PayloadClipboardReset() {
  useEffect(() => {
    clearPayloadClipboard();
  }, []);

  return null;
}

function PayloadClipboardMarkReader() {
  const pathname = useRoutePathname();
  const lastCheckedPathname = useRef<string | null>(null);

  useEffect(() => {
    if (lastCheckedPathname.current === pathname) {
      return;
    }

    lastCheckedPathname.current = pathname;

    if (takeClipboardResetMark()) {
      clearPayloadClipboard();
    }
  }, [pathname]);

  return null;
}

export function PayloadClipboardGuard() {
  useEffect(() => {
    const atSignOut = registerClientSessionCleanup(() => clearPayloadClipboard);
    const atSessionChange = registerSessionChangeCleanup(clearPayloadClipboard);

    return () => {
      atSignOut();
      atSessionChange();
    };
  }, []);

  return (
    <Suspense fallback={null}>
      <PayloadClipboardMarkReader />
    </Suspense>
  );
}
