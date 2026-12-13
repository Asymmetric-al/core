"use client";

import { staffPasswordProofAnswerSchema } from "@asym/api/auth/staff-password-proof-answers";
import { ownApiFetch, STAFF_PROOF_EVENT } from "@asym/database/own-api";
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
import { useEffect, useState } from "react";
import type { FormEvent } from "react";

import { readRoute } from "@/features/mission-control/route-answer";

const PROOF_UNREAD = "Could not verify your password. Try again.";

export function StaffProofPrompt() {
  const [open, setOpen] = useState(false);
  const [complete, setComplete] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    function show() {
      setComplete(false);
      setError("");
      setOpen(true);
    }

    window.addEventListener(STAFF_PROOF_EVENT, show);

    return () => window.removeEventListener(STAFF_PROOF_EVENT, show);
  }, []);

  async function confirm(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();

    if (busy) {
      return;
    }

    const form = event.currentTarget;
    const password = String(new FormData(form).get("password") ?? "");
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
      setComplete(true);
    } catch (error) {
      setError(error instanceof Error ? error.message : PROOF_UNREAD);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent data-sentry-block>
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
          <Button onClick={() => setOpen(false)}>Done</Button>
        ) : (
          <form
            method="post"
            onSubmit={confirm}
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
