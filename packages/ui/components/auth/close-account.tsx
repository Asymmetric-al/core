"use client";

import { runSessionChangeCleanups } from "@asym/auth/client-session";
import { leaveInsteadOfReloading } from "@asym/database/document-reload-claim";
import {
  checkSessionPerson,
  readDocumentScopeForSend,
} from "@asym/database/document-scope";
import { readBrowserSessionSignal } from "@asym/database/document-session";
import { ownApiFetch } from "@asym/database/own-api";
import { readJsonBody } from "@asym/lib/http/fetch-result";
import * as React from "react";

import {
  CLOSED_TITLE,
  closedDescription,
  MAYBE_CLOSED,
} from "./account-closure-notice";
import { prepareClosureOutcome } from "../../lib/account-closure-outcome";
import { hasCodeText, hasErrorText, isOkBody } from "../../lib/api-body";
import { runDetached } from "../../lib/detached";
import { isObjectValue } from "../../lib/guards";
import { LabeledField } from "../primitives/labeled-field";
import { SettingsCard } from "../settings/settings-card";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "../shadcn/alert-dialog";
import { Button, ButtonLink } from "../shadcn/button";
import { Input } from "../shadcn/input";

const PATH = "/api/auth/account-closure";

const MESSAGES = {
  failed: "That didn’t work. Try again.",
  uncertain:
    "We couldn’t confirm whether your account closed. Try again: it’s safe to repeat.",
  retired:
    "This page was opened for a different sign-in. Reload the page, then try again.",
  code: "Enter the 8 digits from the email.",
} as const;

type Step = "start" | "code" | "proved" | "closed";

interface StepBody {
  code?: string;
  confirm?: true;
}

interface StepAnswer {
  ok: true;
  delivery?: unknown;
  stopsMonthlyGifts?: unknown;
}

type Answer =
  | { ok: true; body: StepAnswer }
  | { ok: false; code: string | null; message: string | null };

async function post(path: string, body: StepBody): Promise<Answer> {
  try {
    const response = await ownApiFetch(`${PATH}${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });

    const read = await readJsonBody(response);

    if (read.ok && isOkBody(read.body)) {
      return { ok: true, body: read.body };
    }

    return {
      ok: false,
      code: hasCodeText(read.body) ? read.body.code : null,
      message: hasErrorText(read.body) ? read.body.error : null,
    };
  } catch {
    return { ok: false, code: null, message: null };
  }
}

async function readAvailable(): Promise<boolean> {
  try {
    const { ok, body } = await readJsonBody(await ownApiFetch(PATH));

    return (
      ok &&
      isObjectValue(body) &&
      "available" in body &&
      body.available === true
    );
  } catch {
    return false;
  }
}

type Refusal = Extract<Answer, { ok: false }>;

const SIGNED_OUT = "ACCOUNT_CLOSURE_SIGNED_OUT";

const STILL_OPEN = new Set([
  "ACCOUNT_CLOSURE_LAST_ADMINISTRATOR",
  "ACCOUNT_CLOSURE_OPERATOR",
  "ACCOUNT_CLOSURE_PROOF_REQUIRED",
]);

const DID_NOT_CLOSE = new Set([
  ...STILL_OPEN,
  SIGNED_OUT,
  "ACCOUNT_CLOSURE_INVALID",
  "ACCOUNT_CLOSURE_REFUSED",
  "ACCOUNT_CLOSURE_UNAVAILABLE",
]);

const TRUE_EITHER_WAY = new Set([
  ...STILL_OPEN,
  "ACCOUNT_CLOSURE_ALREADY_CLOSED",
  "ACCOUNT_CLOSURE_CODE_REFUSED",
  "ACCOUNT_CLOSURE_MAIL_NOT_SENT",
  "ACCOUNT_CLOSURE_MAIL_UNAVAILABLE",
  "ACCOUNT_CLOSURE_TOO_MANY",
]);

const isOneOf = (codes: ReadonlySet<string>, code: string | null): boolean =>
  code !== null && codes.has(code);

function leavesUncertain({ code }: Refusal, before: boolean): boolean {
  return before ? !isOneOf(STILL_OPEN, code) : !isOneOf(DID_NOT_CLOSE, code);
}

function refusalText({ code, message }: Refusal, uncertain: boolean): string {
  if (!uncertain || isOneOf(TRUE_EITHER_WAY, code)) {
    return message ?? MESSAGES.failed;
  }

  return code === SIGNED_OUT ? MAYBE_CLOSED : MESSAGES.uncertain;
}

function FormError({ children }: { children: string | null }) {
  return children === null ? null : (
    <p role="alert" className="text-sm text-destructive">
      {children}
    </p>
  );
}

function ClosedNotice({
  stopsGifts,
  leaveHref,
}: {
  stopsGifts: boolean;
  leaveHref: string;
}) {
  const titleRef = React.useRef<HTMLHeadingElement>(null);

  React.useEffect(() => {
    titleRef.current?.focus();
  }, []);

  return (
    <>
      <AlertDialogHeader>
        <AlertDialogTitle ref={titleRef} tabIndex={-1}>
          {CLOSED_TITLE}
        </AlertDialogTitle>
        <AlertDialogDescription>
          {closedDescription(stopsGifts)}
        </AlertDialogDescription>
      </AlertDialogHeader>
      <AlertDialogFooter>
        <ButtonLink render={<a href={leaveHref}>Leave this page</a>} />
      </AlertDialogFooter>
    </>
  );
}

export function CloseAccount() {
  const [available, setAvailable] = React.useState(false);
  const [step, setStep] = React.useState<Step>("start");
  const [confirming, setConfirming] = React.useState(false);
  const [working, setWorking] = React.useState(false);
  const [code, setCode] = React.useState("");
  const [codeError, setCodeError] = React.useState("");
  const [error, setError] = React.useState<string | null>(null);
  const [notice, setNotice] = React.useState("");
  const [stopsGifts, setStopsGifts] = React.useState(false);
  const [leaveHref, setLeaveHref] = React.useState("");
  const [closeUncertain, setCloseUncertain] = React.useState(false);
  const [codesAsked, setCodesAsked] = React.useState(0);
  const inFlight = React.useRef(false);
  const codeRef = React.useRef<HTMLInputElement>(null);
  const startRef = React.useRef<HTMLButtonElement>(null);
  const continueRef = React.useRef<HTMLButtonElement>(null);

  React.useEffect(() => {
    if (codesAsked > 0) {
      codeRef.current?.focus();
    }
  }, [codesAsked]);

  React.useEffect(() => {
    let current = true;

    const read = async () => {
      const answer = await readAvailable();

      if (current) {
        setAvailable(answer);
      }
    };

    runDetached(read());

    return () => {
      current = false;
    };
  }, []);

  if (!available) {
    return null;
  }

  const send = async (path: string, body: StepBody): Promise<Answer | null> => {
    if (inFlight.current) {
      return null;
    }

    setError(null);
    setCodeError("");

    if (readDocumentScopeForSend().kind === "retired") {
      setError(MESSAGES.retired);

      return null;
    }

    inFlight.current = true;
    setWorking(true);

    const answer = await post(path, body);

    inFlight.current = false;
    setWorking(false);

    return answer;
  };

  const sendCode = async () => {
    setNotice("");
    const answer = await send("/code", {});

    if (!answer) {
      return;
    }

    if (!answer.ok) {
      setError(refusalText(answer, closeUncertain));

      return;
    }

    setCode("");
    setStep("code");
    setCodesAsked((asked) => asked + 1);
    setNotice(
      answer.body.delivery === "sent"
        ? "We sent a code to your sign-in email. It works for 10 minutes."
        : "A code should reach your sign-in email soon. If it doesn’t, wait a minute and send a new one.",
    );
  };

  const checkCode = async () => {
    if (!/^(?:[\s-]*\d){8}[\s-]*$/.test(code)) {
      setCodeError(MESSAGES.code);

      return;
    }

    const answer = await send("/proof", { code });

    if (!answer) {
      return;
    }

    if (answer.ok) {
      setNotice("");
      setStep("proved");
      setConfirming(true);
    } else if (answer.code === "ACCOUNT_CLOSURE_CODE_REFUSED") {
      setCodeError(answer.message ?? MESSAGES.code);
    } else {
      setError(refusalText(answer, closeUncertain));
    }
  };

  const close = async () => {
    if (inFlight.current) {
      return;
    }

    const session = readBrowserSessionSignal();
    const outcome = prepareClosureOutcome();
    const leave = leaveInsteadOfReloading(outcome.href, { replace: true });
    const answer = await send("", { confirm: true });
    const sessionNow = readBrowserSessionSignal();

    const stay = () => {
      outcome.forget();
      leave.stay();
    };

    if (!answer || (sessionNow && sessionNow !== session)) {
      checkSessionPerson();
      stay();

      return;
    }

    if (answer.ok) {
      const stopping = answer.body.stopsMonthlyGifts === true;
      runSessionChangeCleanups();
      outcome.record(stopping ? "closed_stopping_gifts" : "closed");
      setStopsGifts(stopping);
      setLeaveHref(outcome.href);
      setStep("closed");
      leave.go();

      return;
    }

    const uncertain = leavesUncertain(answer, closeUncertain);

    if (
      uncertain &&
      !sessionNow &&
      readDocumentScopeForSend().kind === "retired"
    ) {
      leave.go();

      return;
    }

    stay();
    setCloseUncertain(uncertain);
    setError(refusalText(answer, uncertain));

    if (answer.code === "ACCOUNT_CLOSURE_PROOF_REQUIRED") {
      setConfirming(false);
      setStep("start");
    }
  };

  return (
    <SettingsCard
      title="Close your account"
      description="This ends your sign-in everywhere you use it and stops the monthly gifts you set up. Organizations keep their own records, such as past gifts and receipts."
    >
      <div className="flex flex-col gap-4">
        {step === "code" ? (
          <form
            noValidate
            aria-label="Confirm it’s you"
            className="flex flex-col gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              runDetached(checkCode());
            }}
          >
            <LabeledField
              label="Code from the email"
              error={codeError}
              className="max-w-48"
            >
              <Input
                ref={codeRef}
                name="code"
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={16}
                value={code}
                onChange={(event) => {
                  setCode(event.target.value);
                  setCodeError("");
                }}
              />
            </LabeledField>
            <div className="flex flex-wrap gap-3">
              <Button type="submit" disabled={working} focusableWhenDisabled>
                Check code
              </Button>
              <Button
                type="button"
                variant="outline"
                disabled={working}
                focusableWhenDisabled
                onClick={() => runDetached(sendCode())}
              >
                Send a new code
              </Button>
            </div>
          </form>
        ) : null}
        {step === "start" ? (
          <div>
            <Button
              ref={startRef}
              type="button"
              variant="outline"
              disabled={working}
              focusableWhenDisabled
              onClick={() => runDetached(sendCode())}
            >
              Send a code
            </Button>
          </div>
        ) : null}
        {step === "proved" ? (
          <div>
            <Button
              ref={continueRef}
              type="button"
              variant="destructive"
              onClick={() => {
                setError(closeUncertain ? MESSAGES.uncertain : null);
                setConfirming(true);
              }}
            >
              Continue to close
            </Button>
          </div>
        ) : null}
        <p role="status" className="text-sm text-muted-foreground">
          {notice}
        </p>
        {confirming ? null : <FormError>{error}</FormError>}
      </div>

      <AlertDialog
        open={confirming}
        onOpenChange={(open) => {
          if (!working && step !== "closed") {
            setConfirming(open);
            setError(closeUncertain ? MESSAGES.uncertain : null);
          }
        }}
      >
        <AlertDialogContent
          finalFocus={() => startRef.current ?? continueRef.current ?? true}
        >
          {step === "closed" ? (
            <ClosedNotice stopsGifts={stopsGifts} leaveHref={leaveHref} />
          ) : (
            <>
              <AlertDialogHeader>
                <AlertDialogTitle>Close your account?</AlertDialogTitle>
                <AlertDialogDescription>
                  This can’t be undone. You’ll be signed out everywhere, and you
                  won’t be able to sign in to this account again.
                </AlertDialogDescription>
              </AlertDialogHeader>
              <FormError>{error}</FormError>
              <AlertDialogFooter>
                <AlertDialogCancel disabled={working}>
                  {closeUncertain ? "Go back" : "Keep my account"}
                </AlertDialogCancel>
                <Button
                  type="button"
                  variant="destructive"
                  disabled={working}
                  focusableWhenDisabled
                  onClick={() => runDetached(close())}
                >
                  {working ? "Closing…" : "Close my account"}
                </Button>
              </AlertDialogFooter>
            </>
          )}
        </AlertDialogContent>
      </AlertDialog>
    </SettingsCard>
  );
}
