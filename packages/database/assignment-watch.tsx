"use client";

import { useEffect } from "react";
import { z } from "zod";

import { runDetached } from "./detached";
import { requestDocumentReload } from "./document-reload-claim";
import {
  getDocumentScope,
  retireDocumentScope,
  useDocumentScope,
} from "./document-scope";
import { confirmSlowReadsWith, ownApiFetch } from "./own-api";
import { isSessionHeld } from "./session-hold";

const ASSIGNMENT_PATH = "/api/assignment";
const POLL_MS = 2500;
const MIN_GAP_MS = 500;
const FIRST_RETRY_MS = 2000;
const LAST_RETRY_MS = 30_000;
const ANSWER_TIMEOUT_MS = 10_000;
const RETURN_TIMEOUT_MS = 3000;

const liveAssignmentSchema = z.object({
  state: z.literal("live"),
  isTenantAdmin: z.boolean(),
});

let seenAsAdministrator = false;

export async function askIfLive(stopped?: AbortSignal): Promise<boolean> {
  const scope = getDocumentScope();

  if (!scope) {
    return false;
  }

  seenAsAdministrator ||= scope.isTenantAdmin === true;

  const timeout = AbortSignal.timeout(ANSWER_TIMEOUT_MS);

  try {
    const response = await ownApiFetch(ASSIGNMENT_PATH, {
      signal: stopped ? AbortSignal.any([stopped, timeout]) : timeout,
    });

    if (!response.ok) {
      return false;
    }

    const { isTenantAdmin } = liveAssignmentSchema.parse(await response.json());

    if (seenAsAdministrator && !isTenantAdmin) {
      retireDocumentScope();

      return false;
    }

    seenAsAdministrator = isTenantAdmin;

    return true;
  } catch {
    return false;
  }
}

function createSharedConfirmation(): () => Promise<boolean> {
  let current: Promise<boolean> = Promise.resolve(true);
  let next: Promise<boolean> | null = null;

  async function askAfterCurrent(): Promise<boolean> {
    await current;
    next = null;
    current = askIfLive();

    return await current;
  }

  return () => {
    next ??= askAfterCurrent();

    return next;
  };
}

function hideKeptPage(): () => void {
  const { style } = document.documentElement;
  const left = window.scrollX;
  const top = window.scrollY;

  style.setProperty("display", "none", "important");

  return () => {
    style.removeProperty("display");
    window.scrollTo({ left, top, behavior: "instant" });
  };
}

function watchAssignment(): () => void {
  let question: AbortController | null = null;
  let askedAt = Number.NEGATIVE_INFINITY;
  let failures = 0;
  let nextAsk: ReturnType<typeof setTimeout> | undefined;
  let returnDeadline: ReturnType<typeof setTimeout> | undefined;
  let reveal: (() => void) | null = null;

  function showPage() {
    clearTimeout(returnDeadline);
    reveal?.();
    reveal = null;
  }

  function stop() {
    clearTimeout(nextAsk);
    question?.abort();
    question = null;
  }

  async function ask() {
    stop();

    if (isSessionHeld()) {
      showPage();
      nextAsk = setTimeout(() => runDetached(ask()), POLL_MS);

      return;
    }

    const asked = new AbortController();
    question = asked;
    askedAt = performance.now();

    const live = await askIfLive(asked.signal);

    if (question !== asked) {
      return;
    }

    question = null;

    let wait = Math.max(0, askedAt + POLL_MS - performance.now());

    if (live) {
      failures = 0;
      showPage();
    } else {
      wait = Math.min(FIRST_RETRY_MS * 2 ** failures, LAST_RETRY_MS);
      failures += 1;
    }

    nextAsk = setTimeout(() => runDetached(ask()), wait);
  }

  function wake() {
    if (document.visibilityState !== "visible") {
      return;
    }

    const gap = askedAt + MIN_GAP_MS - performance.now();

    if (gap <= 0) {
      runDetached(ask());
    } else if (!question) {
      clearTimeout(nextAsk);
      nextAsk = setTimeout(() => runDetached(ask()), gap);
    }
  }

  function visibilityChanged() {
    if (document.visibilityState === "visible") {
      wake();
    } else {
      stop();
    }
  }

  function pageHidden({ persisted }: PageTransitionEvent) {
    stop();

    if (persisted) {
      reveal ??= hideKeptPage();
    }
  }

  function pageShown({ persisted }: PageTransitionEvent) {
    if (!persisted || !reveal) {
      wake();

      return;
    }

    clearTimeout(returnDeadline);
    returnDeadline = setTimeout(() => {
      if (!requestDocumentReload()) {
        retireDocumentScope();
      }
    }, RETURN_TIMEOUT_MS);

    if (!question) {
      runDetached(ask());
    }
  }

  const releaseConfirmation = confirmSlowReadsWith(createSharedConfirmation());
  document.addEventListener("visibilitychange", visibilityChanged);
  window.addEventListener("focus", wake);
  window.addEventListener("online", wake);
  window.addEventListener("pagehide", pageHidden);
  window.addEventListener("pageshow", pageShown);
  wake();

  return () => {
    stop();
    showPage();
    releaseConfirmation();
    document.removeEventListener("visibilitychange", visibilityChanged);
    window.removeEventListener("focus", wake);
    window.removeEventListener("online", wake);
    window.removeEventListener("pagehide", pageHidden);
    window.removeEventListener("pageshow", pageShown);
  };
}

export function AssignmentWatch() {
  const watched = useDocumentScope() !== null;

  useEffect(() => (watched ? watchAssignment() : undefined), [watched]);

  return null;
}
