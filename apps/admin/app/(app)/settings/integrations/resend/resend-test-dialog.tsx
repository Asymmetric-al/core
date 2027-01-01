"use client";

import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@asym/ui/components/shadcn/alert";
import { Button } from "@asym/ui/components/shadcn/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@asym/ui/components/shadcn/dialog";
import {
  AlertTriangle,
  CheckCircle2,
  Loader2,
  RefreshCw,
  Send,
  XCircle,
} from "lucide-react";
import { useId } from "react";
import type { ReactNode } from "react";

import { runDetached } from "../../../_lib/route-guards";

import type { ResendTestFormApi } from "./use-resend-forms";

type TestEmailStatus = "idle" | "sending" | "success" | "error" | "unknown";

interface ResendTestDialogProps {
  form: ResendTestFormApi;
  open: boolean;
  testStatus: TestEmailStatus;
  testError: string | null;
  fromName: string;
  fromEmail: string;
  onOpenChange: (open: boolean) => void;
  onSendAnother: () => void;
}

export function ResendTestDialog({
  form,
  open,
  testStatus,
  testError,
  fromName,
  fromEmail,
  onOpenChange,
  onSendAnother,
}: ResendTestDialogProps) {
  const pendingActionLabelId = useId();
  const sendHeld = testStatus === "unknown";

  const handleTestSubmit = () => {
    if (sendHeld) {
      return;
    }

    runDetached(form.handleSubmit());
  };

  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogContent className="sm:max-w-md">
        <form
          onSubmit={(event) => {
            event.preventDefault();
            event.stopPropagation();
            handleTestSubmit();
          }}
        >
          <DialogHeader>
            <DialogTitle>
              <span className="flex items-center gap-2">
                <Send className="size-5 text-info" />
                Send test email
              </span>
            </DialogTitle>
            <DialogDescription>
              Send a test email to confirm your Resend configuration is working.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-4 py-4">
            <form.AppField name="testEmail">
              {(field) => (
                <field.TextField
                  label="Recipient email"
                  placeholder="you@example.com"
                  type="email"
                />
              )}
            </form.AppField>

            <div className="rounded-lg border border-border bg-muted p-3 text-sm">
              <div className="grid grid-cols-2 gap-2 text-muted-foreground">
                <span className="text-muted-foreground">From:</span>
                <span className="font-medium">
                  {fromName} &lt;{fromEmail}&gt;
                </span>
                <span className="text-muted-foreground">Subject:</span>
                <span className="font-medium">Resend test email</span>
              </div>
            </div>

            {testStatus === "success" ? (
              <Alert variant="success">
                <CheckCircle2 className="size-4" />
                <AlertTitle>Email Sent!</AlertTitle>
                <AlertDescription>
                  Check your inbox for the test email.
                </AlertDescription>
              </Alert>
            ) : null}

            {testStatus === "error" && testError ? (
              <Alert variant="destructive">
                <XCircle className="size-4" />
                <AlertTitle>Failed to Send</AlertTitle>
                <AlertDescription>{testError}</AlertDescription>
              </Alert>
            ) : null}

            {testStatus === "unknown" && testError ? (
              <Alert variant="warning">
                <AlertTriangle className="size-4" />
                <AlertTitle>The test email may have been sent</AlertTitle>
                <AlertDescription>
                  <p>{testError}</p>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={onSendAnother}
                  >
                    Send another anyway
                  </Button>
                </AlertDescription>
              </Alert>
            ) : null}
          </div>

          <DialogFooter>
            <Button
              onClick={() => onOpenChange(false)}
              type="button"
              variant="outline"
            >
              {testStatus === "success" ? "Close" : "Cancel"}
            </Button>
            <form.Subscribe
              selector={(state) => ({
                canSubmit: state.canSubmit,
                isSubmitting: state.isSubmitting,
              })}
            >
              {({ canSubmit, isSubmitting }) => {
                let buttonLabel = "Send test";

                if (isSubmitting) {
                  buttonLabel = "Sending…";
                } else if (testStatus === "success") {
                  buttonLabel = "Send another";
                }

                let buttonContent: ReactNode = (
                  <>
                    <Send className="mr-2 size-4" />
                    Send Test
                  </>
                );

                if (isSubmitting) {
                  buttonContent = (
                    <>
                      <Loader2 className="mr-2 size-4 animate-spin" />
                      Sending…
                    </>
                  );
                } else if (testStatus === "success") {
                  buttonContent = (
                    <>
                      <RefreshCw className="mr-2 size-4" />
                      Send Another
                    </>
                  );
                }

                return (
                  <Button
                    aria-labelledby={`${pendingActionLabelId}-9`}
                    focusableWhenDisabled={isSubmitting}
                    disabled={!canSubmit || isSubmitting || sendHeld}
                    onClick={handleTestSubmit}
                    type="button"
                  >
                    <span id={`${pendingActionLabelId}-9`} className="sr-only">
                      {buttonLabel}
                    </span>
                    {buttonContent}
                  </Button>
                );
              }}
            </form.Subscribe>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
