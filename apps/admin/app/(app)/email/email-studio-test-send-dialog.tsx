"use client";

import { TenantLink as Link } from "@asym/auth/tenant-navigation";
import {
  Alert,
  AlertTitle,
  AlertDescription,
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
  Field,
  FieldGroup,
  FieldLabel,
} from "@asym/ui/components/shadcn/field";
import { Input } from "@asym/ui/components/shadcn/input";
import { Spinner } from "@asym/ui/components/shadcn/spinner";
import { Send } from "lucide-react";

export interface EmailStudioTestSendDialogProps {
  error?: string | null;
  outcomeUnknown?: boolean;
  onSendAnother?: () => void;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  toEmail: string;
  onToEmailChange: (value: string) => void;
  isSending: boolean;
  onSend: () => void;
}

export function EmailStudioTestSendDialog({
  error,
  outcomeUnknown = false,
  onSendAnother,
  open,
  onOpenChange,
  toEmail,
  onToEmailChange,
  isSending,
  onSend,
}: EmailStudioTestSendDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-105" showCloseButton={!isSending}>
        <form
          onSubmit={(event) => {
            event.preventDefault();

            if (!outcomeUnknown) {
              onSend();
            }
          }}
        >
          <DialogHeader>
            <DialogTitle>Send test email</DialogTitle>
            <DialogDescription>
              Queue a test email to a real inbox using your organization’s
              Resend connection.
            </DialogDescription>
          </DialogHeader>
          {error && outcomeUnknown ? (
            <Alert variant="warning">
              <AlertTitle>The test email may have been sent</AlertTitle>
              <AlertDescription>
                <p>{error}</p>
                {onSendAnother ? (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={onSendAnother}
                  >
                    Send another anyway
                  </Button>
                ) : null}
              </AlertDescription>
            </Alert>
          ) : error ? (
            <Alert variant="destructive">
              <AlertTitle>The test email could not be queued</AlertTitle>
              <AlertDescription>
                <p>{error}</p>
                <Link
                  href="/settings/integrations/resend"
                  className="underline underline-offset-4"
                >
                  Check Resend connection
                </Link>
              </AlertDescription>
            </Alert>
          ) : null}
          <FieldGroup className="py-2">
            <Field>
              <FieldLabel htmlFor="test-to-email">Recipient</FieldLabel>
              <Input
                id="test-to-email"
                type="email"
                required
                placeholder="you@example.com"
                value={toEmail}
                disabled={isSending}
                onChange={(event) => onToEmailChange(event.target.value)}
              />
            </Field>
          </FieldGroup>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => onOpenChange(false)}
              disabled={isSending}
            >
              Cancel
            </Button>
            <Button
              focusableWhenDisabled={isSending}
              type="submit"
              disabled={
                isSending || outcomeUnknown || toEmail.trim().length === 0
              }
            >
              {isSending ? (
                <Spinner data-icon="inline-start" />
              ) : (
                <Send data-icon="inline-start" />
              )}
              Send
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
