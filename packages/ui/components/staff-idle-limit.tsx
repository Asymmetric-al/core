"use client";

import "./staff-idle-limit.css";

import { runSessionEndCleanups } from "@asym/auth/client-session";
import { signOutOnServer } from "@asym/auth/client-signout";
import {
  appPathname,
  reloadDocument,
  withAppBasePath,
} from "@asym/database/document-reload";
import { requestDocumentReload } from "@asym/database/document-reload-claim";
import { retireDocumentScope } from "@asym/database/document-scope";
import { holdTypedPage } from "@asym/database/held-page";
import { ownApiFetch } from "@asym/database/own-api";
import {
  STAFF_ACTIVITY_HEADER,
  STAFF_ACTIVITY_PATH,
  staffDeadlinesOf,
} from "@asym/database/session-activity";
import type { StaffDeadlines } from "@asym/database/session-activity";
import { isSessionHeld, sessionHoldsBegun } from "@asym/database/session-hold";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { createPortal } from "react-dom";

import { Alert, AlertDescription, AlertTitle } from "./shadcn/alert";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "./shadcn/alert-dialog";
import { Button, ButtonLink } from "./shadcn/button";
import { hasCodeText } from "../lib/api-body";
import { runDetached } from "../lib/detached";
import { isNumeric, isObjectValue } from "../lib/guards";
import { shieldPageWhile } from "../lib/page-shield";
import {
  UnconfirmedChangeNote,
  useUnconfirmedChangeToast,
} from "./unconfirmed-change";

export const STAFF_ACTIVITY_SENT_KEY = "asym-staff-activity-sent";
export const STAFF_ACTIVITY_EVERY_MS = 5 * 60_000;
export const STAFF_WARNING_BEFORE_MS = 5 * 60_000;
export const STAFF_REREAD_WAIT_MS = 10_000;
const SIGN_OUT_FAILED = "Unable to sign out. Please try again.";
const UNVERIFIED = "Unable to verify your session. Trying again.";

const PERSON_INPUTS = [
  "pointerdown",
  "keydown",
  "touchstart",
  "wheel",
  "click",
] as const;

type Warning = {
  kind: "idle" | "absolute";
  endsAt: number;
  onDeviceAt: number;
} | null;

function timeOf(value: string | null | undefined): number | null {
  if (!value) {
    return null;
  }

  const time = Date.parse(value);

  return Number.isFinite(time) ? time : null;
}

const STAFF_ACTIVITY_SENDING_KEY = "asym-staff-activity-sending";
const STAFF_ACKNOWLEDGED_KEY = "asym-staff-end-acknowledged";

type Renewal = { at: number; deadlines: StaffDeadlines | null };

function isRenewalRecord(value: unknown): value is { at: number } {
  return isObjectValue(value) && "at" in value && isNumeric(value.at);
}

function isUnrestrictedBody(
  body: unknown,
): body is { idleEndsAt: null; endsAt: null } {
  return (
    isObjectValue(body) &&
    "idleEndsAt" in body &&
    body.idleEndsAt === null &&
    "endsAt" in body &&
    body.endsAt === null
  );
}

function renewalOf(raw: string | null): Renewal | null {
  try {
    const value: unknown = JSON.parse(raw ?? "null");

    if (isNumeric(value)) {
      return { at: value, deadlines: null };
    }

    if (isRenewalRecord(value)) {
      const told = "deadlines" in value ? value.deadlines : null;

      return { at: value.at, deadlines: staffDeadlinesOf(told) };
    }
  } catch {
    return null;
  }

  return null;
}

function stored(key: string, value?: string | null): string | null {
  try {
    if (value === undefined) {
      return window.localStorage.getItem(key);
    }

    if (value === null) {
      window.localStorage.removeItem(key);
    } else {
      window.localStorage.setItem(key, value);
    }
  } catch {
    return null;
  }

  return null;
}

export function lastSentAt(now: number, own: number): number {
  let last = own <= now ? own : 0;

  for (const key of [STAFF_ACTIVITY_SENT_KEY, STAFF_ACTIVITY_SENDING_KEY]) {
    const at = renewalOf(stored(key))?.at;

    if (at !== undefined && Number.isFinite(at) && at > last && at <= now) {
      last = at;
    }
  }

  return last;
}

function clockTime(at: number): string {
  return new Intl.DateTimeFormat(undefined, {
    hour: "numeric",
    minute: "2-digit",
  }).format(at);
}

function minutesLeft(endsAt: number, now: number): number {
  return Math.max(1, Math.ceil((endsAt - now) / 60_000));
}

type SessionStatus =
  | "live"
  | "checking"
  | "unavailable"
  | "ended"
  | "unrestricted";

function isVerified(status: SessionStatus) {
  return status === "live" || status === "unrestricted";
}

const concealsPage = (status: SessionStatus) => !isVerified(status);

function focusedElement(): HTMLElement | null {
  const active = document.activeElement;

  return active instanceof HTMLElement ? active : null;
}

const CONCEALED = "data-staff-session-concealed";
const ENDED = "data-staff-session-ended";

type Sent = { wall: number; elapsed: number };

type Anchor = Sent & { server: number };

function sentNow(): Sent {
  return { wall: Date.now(), elapsed: performance.now() };
}

function documentRequestSent(): Sent | null {
  try {
    const [entry] = performance.getEntriesByType("navigation");

    const elapsed =
      entry !== undefined &&
      "requestStart" in entry &&
      isNumeric(entry.requestStart)
        ? entry.requestStart
        : 0;

    const wall = Date.now() - (performance.now() - elapsed);

    return Number.isFinite(wall) ? { wall, elapsed } : null;
  } catch {
    return null;
  }
}

function deadlineOf(deadlines: StaffDeadlines): number {
  return Math.min(
    Date.parse(deadlines.idleEndsAt),
    timeOf(deadlines.endsAt) ?? Infinity,
  );
}

function anchorAt(checkedAt: string, sent: Sent): Anchor {
  return { server: Date.parse(checkedAt), ...sent };
}

const subscribeNever = () => () => undefined;

function shownWarning(
  status: SessionStatus,
  warning: Warning,
  noticeWarning: Warning | undefined,
): Warning {
  if (status === "live") {
    return warning ?? noticeWarning ?? null;
  }

  if (status === "unrestricted") {
    return noticeWarning ?? null;
  }

  return null;
}

function warningDescription(
  warning: Warning,
  signedOutAt: string,
  appName: string,
): string | null {
  if (warning === null) {
    return null;
  }

  return warning.kind === "absolute"
    ? `You will be signed out at ${signedOutAt}. For security, ${appName} signs you out 12 hours after you sign in. Save your work, then sign in again.`
    : `You will be signed out at ${signedOutAt}. For security, ${appName} signs you out after 60 minutes without activity.`;
}

function signInHref(): string {
  const { pathname, search } = window.location;

  const params = new URLSearchParams({
    reason: "expired",
    next: `${appPathname(pathname)}${search}`,
  });

  return `${withAppBasePath("/login")}?${params}`;
}

function HeldPageDialog({ unverified }: { unverified: boolean }) {
  const signIn = useRef<HTMLAnchorElement>(null);

  return (
    <AlertDialog open>
      <AlertDialogContent
        initialFocus={signIn}
        finalFocus={false}
        portalProps={{
          container: document.body,
          className: "staff-session-status-portal",
        }}
      >
        <AlertDialogHeader>
          <AlertDialogTitle>Your session has ended</AlertDialogTitle>
          <AlertDialogDescription render={<div />}>
            <p>
              What you were typing is still on this page. Sign in again in a new
              tab, as yourself, and it comes back here. It is discarded after 12
              hours, or if someone else signs in.
            </p>
            <UnconfirmedChangeNote />
          </AlertDialogDescription>
        </AlertDialogHeader>
        <p role="status" className="text-sm text-muted-foreground">
          {unverified ? UNVERIFIED : ""}
        </p>
        <AlertDialogFooter>
          <Button variant="outline" onClick={retireDocumentScope}>
            Discard this page
          </Button>
          <ButtonLink
            ref={signIn}
            href={signInHref()}
            target="_blank"
            rel="noopener"
          >
            Sign in again
          </ButtonLink>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

const kept = new WeakMap<
  StaffDeadlines,
  { deadlines: StaffDeadlines; anchor: Anchor }
>();

function serverNow(anchor: Anchor): number {
  return (
    anchor.server +
    Math.max(Date.now() - anchor.wall, performance.now() - anchor.elapsed)
  );
}

export function StaffIdleLimit({
  deadlines,
  appName,
  holdTypedWork = false,
  signOutOperation = signOutOnServer,
  requestReload = requestDocumentReload,
}: {
  holdTypedWork?: boolean;
  signOutOperation?: typeof signOutOnServer;
  requestReload?: typeof requestDocumentReload;
  deadlines: StaffDeadlines;
  appName: string;
}) {
  const hydrating = useSyncExternalStore(
    subscribeNever,
    () => false,
    () => true,
  );

  const [start] = useState(() => {
    const known = kept.get(deadlines) ?? {
      deadlines,
      anchor: anchorAt(
        deadlines.checkedAt,
        (hydrating && documentRequestSent()) || sentNow(),
      ),
    };

    kept.set(deadlines, known);

    return known;
  });

  const given = useRef(deadlines);
  const [current, setCurrent] = useState(start.deadlines);
  const currentRef = useRef(start.deadlines);
  const [warning, setWarning] = useState<Warning>(null);
  const anchor = useRef(start.anchor);
  const [now, setNow] = useState(() => serverNow(start.anchor));
  const [clockBase] = useState(sentNow);
  const sentAt = useRef(0);
  const inFlight = useRef<Promise<unknown> | null>(null);
  const warningOpen = useRef(false);
  const acknowledged = useRef(0);
  const signingOut = useRef(false);

  const [signOutNotice, setSignOutNotice] = useState<{
    warning: NonNullable<Warning>;
    message: string | null;
  } | null>(null);

  const [status, setStatus] = useState<SessionStatus>("live");
  const session = useRef<SessionStatus>("live");
  const concealment = useRef<HTMLSpanElement>(null);
  const returnFocus = useRef<HTMLElement | null>(null);
  const focusBeforeWarning = useRef<HTMLElement | null>(null);
  const [verifiedReturns, setVerifiedReturns] = useState(0);
  const [unverified, setUnverified] = useState(false);
  const [shownAfterEnd, setShownAfterEnd] = useState(false);
  const signInAgain = useRef<HTMLButtonElement>(null);
  const [holding, setHolding] = useState<"covered" | "unverified" | null>(null);
  const checkAgain = useRef<(() => void) | null>(null);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;

    return () => {
      mounted.current = false;
    };
  }, []);
  useEffect(() => shieldPageWhile(concealment.current, CONCEALED), []);
  useUnconfirmedChangeToast(holding === null && isVerified(status));

  const transition = useCallback((next: SessionStatus) => {
    const wasConcealed = concealsPage(session.current);
    const concealed = signingOut.current || concealsPage(next);

    if (concealed && !wasConcealed) {
      returnFocus.current = warningOpen.current
        ? focusBeforeWarning.current
        : focusedElement();
    }

    const marker = concealment.current;
    marker?.toggleAttribute(CONCEALED, concealed);
    marker?.toggleAttribute(ENDED, next === "ended");

    if (marker && concealed) {
      marker.textContent = "";
    }

    if (wasConcealed && !concealed) {
      setVerifiedReturns((count) => count + 1);
    }

    if (next === "unavailable") {
      setUnverified(true);
    } else if (next !== "checking") {
      setUnverified(false);
    }

    session.current = next;
    setStatus(next);
  }, []);

  useEffect(() => {
    if (!verifiedReturns || !isVerified(session.current)) {
      return;
    }

    const target = returnFocus.current;

    if (target?.isConnected) {
      target.focus({ preventScroll: true });
    }

    if (concealment.current) {
      concealment.current.textContent =
        "Session verified. You can continue working.";
    }
  }, [verifiedReturns]);

  useEffect(
    () =>
      holdTypedWork
        ? holdTypedPage({
            cover: () => {
              signingOut.current = false;
              transition("ended");
              setHolding("covered");
              runSessionEndCleanups();
            },
            stayCovered: () => setHolding("unverified"),
            resume: () => {
              transition("checking");
              setHolding(null);
              checkAgain.current?.();
            },
          })
        : undefined,
    [holdTypedWork, transition],
  );

  const showPageAfterEnd = useCallback(() => {
    if (session.current !== "ended") {
      return;
    }

    concealment.current?.removeAttribute(CONCEALED);
    setShownAfterEnd(true);
  }, []);

  useEffect(() => {
    if (!shownAfterEnd) {
      return;
    }

    const target = returnFocus.current;
    returnFocus.current = null;

    if (target?.isConnected) {
      target.focus({ preventScroll: true });
    }
  }, [shownAfterEnd]);
  const ended = status === "ended";

  const shown = shownWarning(status, warning, signOutNotice?.warning);

  useEffect(() => {
    warningOpen.current = shown !== null;
  }, [shown]);

  const accept = useCallback(
    (next: StaffDeadlines | null, sent: Sent) => {
      if (!next || Date.parse(next.checkedAt) < anchor.current.server) {
        return;
      }

      anchor.current = anchorAt(next.checkedAt, sent);

      if (
        session.current !== "live" &&
        serverNow(anchor.current) < deadlineOf(next)
      ) {
        transition("live");
      }

      const earlier = currentRef.current;

      if (
        earlier.idleEndsAt !== next.idleEndsAt ||
        earlier.endsAt !== next.endsAt
      ) {
        currentRef.current = next;
        setCurrent(next);
      }

      kept.set(given.current, {
        deadlines: currentRef.current,
        anchor: anchor.current,
      });
    },
    [transition],
  );

  const ask = useCallback(
    async (
      method: "GET" | "POST",
      signal?: AbortSignal,
    ): Promise<StaffDeadlines | null> => {
      const sent = sentNow();
      const holdsBegun = sessionHoldsBegun();

      try {
        const response = await ownApiFetch(STAFF_ACTIVITY_PATH, {
          method,
          keepalive: method === "POST",
          signal,
          headers:
            method === "POST"
              ? { [STAFF_ACTIVITY_HEADER]: "1", accept: "application/json" }
              : { accept: "application/json" },
        });

        if (!response.ok && response.status !== 401) {
          return null;
        }

        const body: unknown = await response.json();

        if (
          !mounted.current ||
          signal?.aborted ||
          sessionHoldsBegun() !== holdsBegun ||
          session.current === "ended" ||
          session.current === "unrestricted"
        ) {
          return null;
        }

        if (response.status === 401) {
          if (hasCodeText(body) && body.code === "SESSION_EXPIRED") {
            transition("ended");
            runSessionEndCleanups();
            requestReload("refused");
          }

          return null;
        }

        if (isUnrestrictedBody(body)) {
          transition("unrestricted");

          return null;
        }

        const next = staffDeadlinesOf(body);
        accept(next, sent);

        return next;
      } catch {
        return null;
      }
    },
    [accept, requestReload, transition],
  );

  const pageNow = useCallback(
    () => clockBase.wall + performance.now() - clockBase.elapsed,
    [clockBase],
  );

  const signal = useCallback(
    (force: boolean) => {
      if (session.current !== "live") {
        return Promise.resolve();
      }

      if (inFlight.current) {
        return inFlight.current;
      }

      const at = pageNow();

      if (
        !force &&
        at - lastSentAt(at, sentAt.current) < STAFF_ACTIVITY_EVERY_MS
      ) {
        return Promise.resolve();
      }

      const claim = String(at);
      stored(STAFF_ACTIVITY_SENDING_KEY, claim);

      const sending = (async () => {
        try {
          const renewed = await ask("POST");

          if (!renewed) {
            return;
          }

          sentAt.current = at;

          stored(
            STAFF_ACTIVITY_SENT_KEY,
            JSON.stringify({ at, deadlines: renewed }),
          );
        } finally {
          inFlight.current = null;

          if (stored(STAFF_ACTIVITY_SENDING_KEY) === claim) {
            stored(STAFF_ACTIVITY_SENDING_KEY, null);
          }
        }
      })();

      inFlight.current = sending;

      return sending;
    },
    [ask, pageNow],
  );

  useEffect(() => {
    let held = false;

    const onInput = (event: Event) => {
      const repeatedKey = "repeat" in event && event.repeat === true;
      const repeated = repeatedKey || (event.type === "click" && held);

      held = event.type === "keydown" && repeatedKey;

      if (
        !event.isTrusted ||
        repeated ||
        warningOpen.current ||
        document.visibilityState !== "visible"
      ) {
        return;
      }

      runDetached(signal(false));
    };

    for (const name of PERSON_INPUTS) {
      window.addEventListener(name, onInput, { capture: true, passive: true });
    }

    const onStorage = (event: StorageEvent) => {
      if (event.key !== STAFF_ACTIVITY_SENT_KEY || session.current !== "live") {
        return;
      }

      const told = renewalOf(event.newValue);

      if (!told?.deadlines) {
        runDetached(ask("GET"));

        return;
      }

      accept(told.deadlines, sentNow());
    };

    window.addEventListener("storage", onStorage);

    return () => {
      for (const name of PERSON_INPUTS) {
        window.removeEventListener(name, onInput, { capture: true });
      }

      window.removeEventListener("storage", onStorage);
    };
  }, [accept, ask, signal]);

  useEffect(() => {
    const idleEndsAt = Date.parse(current.idleEndsAt);
    const endsAt = timeOf(current.endsAt);
    const deadline = deadlineOf(current);
    const absolute = endsAt !== null && endsAt <= idleEndsAt;
    let timer = 0;
    let rereadFor = 0;
    let verifying: AbortController | null = null;
    let disposed = false;

    const evaluate = () => {
      if (
        disposed ||
        verifying ||
        session.current === "ended" ||
        session.current === "unrestricted"
      ) {
        return;
      }

      window.clearTimeout(timer);
      const at = serverNow(anchor.current);
      setNow(at);

      if (at >= deadline || session.current !== "live") {
        transition("checking");
        setWarning(null);
        verifying = new AbortController();
        const check = verifying;
        timer = window.setTimeout(() => check.abort(), STAFF_REREAD_WAIT_MS);
        runDetached(
          (async () => {
            const next = await ask("GET", check.signal);

            if (
              disposed ||
              verifying !== check ||
              session.current === "ended" ||
              session.current === "unrestricted"
            ) {
              return;
            }

            window.clearTimeout(timer);
            verifying = null;

            if (currentRef.current !== current) {
              return;
            }

            if (next && serverNow(anchor.current) < deadline) {
              evaluate();
            } else {
              transition("unavailable");
              timer = window.setTimeout(evaluate, STAFF_REREAD_WAIT_MS);
            }
          })(),
        );

        return;
      }

      const warnAt = deadline - STAFF_WARNING_BEFORE_MS;

      if (at < warnAt) {
        setWarning(null);
        timer = window.setTimeout(evaluate, warnAt - at);

        return;
      }

      if (
        absolute &&
        (acknowledged.current === deadline ||
          stored(STAFF_ACKNOWLEDGED_KEY) === String(deadline))
      ) {
        setWarning(null);
        timer = window.setTimeout(evaluate, deadline - at);

        return;
      }

      if (!absolute && rereadFor !== deadline) {
        rereadFor = deadline;
        runDetached(
          (async () => {
            await ask("GET");

            if (rereadFor === deadline && currentRef.current === current) {
              evaluate();
            }
          })(),
        );
        timer = window.setTimeout(
          evaluate,
          Math.min(STAFF_REREAD_WAIT_MS, deadline - at),
        );

        return;
      }

      if (!warningOpen.current) {
        focusBeforeWarning.current = focusedElement();
      }

      setWarning((earlier) =>
        earlier?.endsAt === deadline
          ? earlier
          : {
              kind: absolute ? "absolute" : "idle",
              endsAt: deadline,
              onDeviceAt: deadline - at + Date.now(),
            },
      );
      timer = window.setTimeout(evaluate, (deadline - at) % 60_000 || 60_000);
    };

    evaluate();

    checkAgain.current = () => {
      verifying?.abort();
      verifying = null;
      evaluate();
    };

    const onVisible = () => {
      if (document.visibilityState === "visible") {
        evaluate();
      }
    };

    const onPageShow = (event: PageTransitionEvent) => {
      if (event.persisted) {
        evaluate();
      }
    };

    window.addEventListener("pageshow", onPageShow);
    document.addEventListener("visibilitychange", onVisible);

    return () => {
      disposed = true;
      verifying?.abort();
      window.removeEventListener("pageshow", onPageShow);
      rereadFor = -1;
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [ask, current, transition]);

  const signOut = useCallback(() => {
    if (signingOut.current || !shown) {
      return;
    }

    signingOut.current = true;
    setSignOutNotice({ warning: shown, message: null });
    concealment.current?.setAttribute(CONCEALED, "");
    runSessionEndCleanups();

    const failed = (message: string) => {
      signingOut.current = false;
      concealment.current?.toggleAttribute(
        CONCEALED,
        concealsPage(session.current),
      );
      setSignOutNotice({ warning: shown, message });
    };

    const finish = async () => {
      const result = await signOutOperation();

      if (result.ok && isSessionHeld()) {
        retireDocumentScope();
      }

      if (!mounted.current || session.current === "ended") {
        return;
      }

      if (result.ok) {
        transition("ended");
        requestReload("refused");

        return;
      }

      failed(result.message ?? SIGN_OUT_FAILED);
    };

    finish().catch(() => {
      if (mounted.current && session.current !== "ended") {
        failed(SIGN_OUT_FAILED);
      }
    });
  }, [requestReload, shown, signOutOperation, transition]);

  const keep = useCallback(() => {
    if (signingOut.current || !shown) {
      return;
    }

    if (shown.kind === "absolute") {
      acknowledged.current = shown.endsAt;
      stored(STAFF_ACKNOWLEDGED_KEY, String(shown.endsAt));
    } else {
      runDetached(signal(true));
    }

    setSignOutNotice(null);
    setWarning(null);
  }, [signal, shown]);

  const marker = (
    <span
      ref={concealment}
      role="status"
      aria-live="polite"
      className="sr-only"
    />
  );

  if (holding) {
    return (
      <>
        {marker}
        <HeldPageDialog unverified={holding === "unverified"} />
      </>
    );
  }

  if (status === "ended" && !shownAfterEnd) {
    return (
      <>
        {marker}
        <AlertDialog open key="ended">
          <AlertDialogContent
            initialFocus={signInAgain}
            finalFocus={false}
            portalProps={{
              container: document.body,
              className: "staff-session-status-portal",
            }}
          >
            <AlertDialogHeader>
              <AlertDialogTitle>Your session has ended</AlertDialogTitle>
              <AlertDialogDescription>
                Sign in again to continue. Nothing on this page can be saved
                now. If you have unsaved work here, show the page and copy it
                first.
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <Button variant="outline" onClick={showPageAfterEnd}>
                Show page to copy work
              </Button>
              <Button ref={signInAgain} onClick={() => reloadDocument()}>
                Sign in again
              </Button>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </>
    );
  }

  if (status === "checking" || status === "unavailable") {
    return (
      <>
        {marker}
        <AlertDialog open key="checking">
          <AlertDialogContent
            finalFocus={() => {
              if (!isVerified(session.current)) {
                return session.current !== "ended";
              }

              const target = returnFocus.current;

              return target?.isConnected ? target : false;
            }}
            portalProps={{
              container: document.body,
              className: "staff-session-status-portal",
            }}
          >
            <AlertDialogHeader>
              <AlertDialogTitle>
                {status === "checking"
                  ? "Checking your session"
                  : "Unable to verify your session"}
              </AlertDialogTitle>
              <AlertDialogDescription>
                Work can resume once {appName} confirms your session.
              </AlertDialogDescription>
            </AlertDialogHeader>
            <p role="status" aria-live="polite" className="sr-only">
              {unverified ? UNVERIFIED : ""}
            </p>
            <AlertDialogFooter>
              <Button onClick={() => reloadDocument()}>Reload page</Button>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </>
    );
  }

  const left = warning ? minutesLeft(warning.endsAt, now) : 0;
  const signedOutAt = warning ? clockTime(warning.onDeviceAt) : "";

  return (
    <>
      {marker}
      {ended
        ? createPortal(
            <div
              data-staff-session-status=""
              className="fixed inset-x-4 bottom-4 z-50 mx-auto max-w-md"
            >
              <Alert variant="destructive">
                <AlertTitle>Your session has ended</AlertTitle>
                <AlertDescription>
                  <p>
                    Copy anything you want to keep, then sign in again. Nothing
                    on this page can be saved.
                  </p>
                  <Button size="sm" onClick={() => reloadDocument()}>
                    Sign in again
                  </Button>
                </AlertDescription>
              </Alert>
            </div>,
            document.body,
          )
        : null}
      <AlertDialog
        open={shown !== null}
        onOpenChange={(open) => {
          if (!open) {
            keep();
          }
        }}
      >
        <AlertDialogContent
          portalProps={{ className: "staff-session-status-portal" }}
        >
          <AlertDialogHeader>
            <AlertDialogTitle>
              {shown?.kind === "absolute"
                ? "Your session ends soon"
                : "Are you still there?"}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {warningDescription(warning, signedOutAt, appName)}
            </AlertDialogDescription>
          </AlertDialogHeader>
          {warning ? (
            <p
              className="text-sm font-medium text-foreground"
              data-testid="staff-idle-limit-countdown"
            >
              {left === 1 ? "1 minute left" : `${left} minutes left`}
            </p>
          ) : null}
          {signOutNotice?.message === null ? (
            <p role="status" className="text-sm text-muted-foreground">
              Signing out…
            </p>
          ) : null}
          {signOutNotice?.message ? (
            <p className="text-sm text-destructive" role="alert">
              {signOutNotice.message}
            </p>
          ) : null}
          <AlertDialogFooter>
            <Button variant="outline" onClick={signOut}>
              Sign out
            </Button>
            <AlertDialogAction>
              {shown?.kind === "absolute" ? "Continue" : "Stay signed in"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
