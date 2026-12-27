"use client";

import { staffPasswordProofAnswerSchema } from "@asym/api/auth/staff-password-proof-answers";
import {
  ownApiFetch,
  STAFF_PROOF_EVENT,
  waitForStaffProofWith,
} from "@asym/database/own-api";
import { LabeledField } from "@asym/ui/components/primitives/labeled-field";
import { Button } from "@asym/ui/components/shadcn/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@asym/ui/components/shadcn/dialog";
import { Input } from "@asym/ui/components/shadcn/input";
import { useEffect, useRef, useState } from "react";
import type { SubmitEvent } from "react";

import { readRoute } from "@/features/mission-control/route-answer";
import { runDetached } from "@/lib/detached";
import { isString } from "@/lib/value-guards";

const PROOF_UNREAD = "Could not verify your password. Try again.";

export function StaffProofPrompt() {
  const dialogRef = useRef<HTMLDivElement>(null);
  const waiting = useRef<((confirmed: boolean) => void)[] | null>(null);
  const [open, setOpen] = useState(false);
  const [complete, setComplete] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    function show() {
      waiting.current ??= [];
      setComplete(false);
      setError("");
      setOpen(true);
    }

    window.addEventListener(STAFF_PROOF_EVENT, show);

    const forget = waitForStaffProofWith(() => {
      const waiters = waiting.current;

      return (
        waiters &&
        new Promise<boolean>((resolve) => {
          waiters.push(resolve);
        })
      );
    });

    return () => {
      window.removeEventListener(STAFF_PROOF_EVENT, show);
      forget();
    };
  }, []);

  function close(confirmed: boolean) {
    const waiters = waiting.current ?? [];
    waiting.current = null;
    setOpen(false);

    for (const answer of waiters) {
      answer(confirmed);
    }
  }

  useEffect(() => {
    if (open && complete) {
      dialogRef.current?.focus();
    }
  }, [open, complete]);

  async function confirm(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();

    if (busy) {
      return;
    }

    const form = event.currentTarget;
    const rawPassword = new FormData(form).get("password");
    const password = isString(rawPassword) ? rawPassword : "";
    form.reset();
    setBusy(true);
    setError("");

    try {
      await readRoute(
        () =>
          ownApiFetch("/api/admin/staff-session/password", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ password }),
          }),
        staffPasswordProofAnswerSchema,
        { refused: "Identity verification failed.", unread: PROOF_UNREAD },
      );

      if ((waiting.current?.length ?? 0) > 0) {
        close(true);
      } else {
        setComplete(true);
      }
    } catch (caughtError) {
      setError(
        caughtError instanceof Error ? caughtError.message : PROOF_UNREAD,
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) {
          close(complete);
        }
      }}
    >
      <DialogContent ref={dialogRef} data-sentry-block>
        <DialogHeader>
          <DialogTitle>
            {complete ? "Identity confirmed" : "Confirm your identity"}
          </DialogTitle>
          <DialogDescription>
            {complete
              ? "Close this window and try your action again."
              : "Enter your current password. If you haven’t set one, use Forgot password on the sign-in page to set it."}
          </DialogDescription>
        </DialogHeader>
        {complete ? (
          <Button onClick={() => close(true)}>Done</Button>
        ) : (
          <form
            method="post"
            onSubmit={(event) => {
              runDetached(confirm(event));
            }}
            className="flex flex-col gap-4"
          >
            <LabeledField label="Current password">
              <Input
                name="password"
                type="password"
                autoComplete="current-password"
                required
              />
            </LabeledField>
            {error && <p role="alert">{error}</p>}
            <Button type="submit" disabled={busy}>
              Confirm identity
            </Button>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
