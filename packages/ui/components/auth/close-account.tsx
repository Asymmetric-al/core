"use client";

import { readDocumentScopeForSend } from "@asym/database/document-scope";
import { ownApiFetch } from "@asym/database/own-api";
import { readJsonBody } from "@asym/lib/http/fetch-result";
import * as React from "react";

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
import { Button } from "../shadcn/button";
import { Input } from "../shadcn/input";

const PATH = "/api/auth/account-closure";

const MESSAGES = {
  failed: "That didn’t work, and your account is still open. Try again.",
  uncertain:
    "We couldn’t confirm whether your account closed. Try again: it’s safe to repeat.",
  maybeClosed:
    "You’re signed out, and your account may already be closed. To check, try to sign in again.",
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

const isUncertain = ({ code }: { code: string | null }): boolean =>
  code === null || code === "ACCOUNT_CLOSURE_UNCERTAIN";

function FormError({ children }: { children: string | null }) {
  return children === null ? null : (
    <p role="alert" className="text-sm text-destructive">
      {children}
    </p>
  );
}

function ClosedNotice({ stopsGifts }: { stopsGifts: boolean }) {
  return (
    <>
      <AlertDialogHeader>
        <AlertDialogTitle>Your account is closed</AlertDialogTitle>
        <AlertDialogDescription>
          We’re now removing your sign-in and your stored photos.
          {stopsGifts
            ? " Each monthly gift you set up is being stopped. That can take a little while to finish."
            : null}
        </AlertDialogDescription>
      </AlertDialogHeader>
      <AlertDialogFooter>
        <Button type="button" onClick={() => window.location.reload()}>
          Leave this page
        </Button>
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
  const inFlight = React.useRef(false);
  const closeUncertain = React.useRef(false);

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
      setError(answer.message ?? MESSAGES.failed);

      return;
    }

    setCode("");
    setStep("code");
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
      setError(answer.message ?? MESSAGES.failed);
    }
  };

  const close = async () => {
    const answer = await send("", { confirm: true });

    if (!answer) {
      return;
    }

    if (answer.ok) {
      setStopsGifts(answer.body.stopsMonthlyGifts === true);
      setStep("closed");

      return;
    }

    if (isUncertain(answer)) {
      closeUncertain.current = true;
      setError(MESSAGES.uncertain);

      return;
    }

    if (
      closeUncertain.current &&
      answer.code === "ACCOUNT_CLOSURE_SIGNED_OUT"
    ) {
      setError(MESSAGES.maybeClosed);

      return;
    }

    setError(answer.message ?? MESSAGES.failed);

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
            <LabeledField label="Code from the email" error={codeError}>
              <Input
                name="code"
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={16}
                className="max-w-48"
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
              type="button"
              variant="destructive"
              onClick={() => {
                setError(null);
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
            setError(null);
          }
        }}
      >
        <AlertDialogContent>
          {step === "closed" ? (
            <ClosedNotice stopsGifts={stopsGifts} />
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
                  Keep my account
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
