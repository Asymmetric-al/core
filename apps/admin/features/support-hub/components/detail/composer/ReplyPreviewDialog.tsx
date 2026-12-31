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
import { Loader2, Send } from "lucide-react";
import * as React from "react";

import { ReplyAddresses } from "./ReplyDelivery";
import type { EmailReply } from "./use-email-reply";

interface ReplyPreviewDialogProps {
  onClosed: () => void;
  reply: EmailReply;
}

export function ReplyPreviewDialog({
  onClosed,
  reply,
}: ReplyPreviewDialogProps) {
  const titleRef = React.useRef<HTMLHeadingElement>(null);
  const { preview } = reply;
  const isSending = reply.pendingAction === "send";

  return (
    <Dialog
      open={preview !== null}
      onOpenChange={(open) => {
        if (!open && !isSending) {
          reply.closePreview();
        }
      }}
    >
      {preview ? (
        <DialogContent
          scrollable
          className="sm:max-w-2xl"
          initialFocus={titleRef}
          finalFocus={() => {
            onClosed();

            return false;
          }}
        >
          <DialogHeader>
            <DialogTitle ref={titleRef} tabIndex={-1}>
              {preview.needsCheck
                ? "Check your reply"
                : "Preview of your reply"}
            </DialogTitle>
            <DialogDescription>
              Who gets this email, and how it will look.
            </DialogDescription>
          </DialogHeader>
          {preview.isChanged ? (
            <Alert variant="warning">
              <AlertTitle>This email is not the one you saw before</AlertTitle>
              <AlertDescription>
                An address, the sender or your signature changed. Check it
                before it leaves.
              </AlertDescription>
            </Alert>
          ) : null}
          <ReplyAddresses target={preview.review.target} />
          {preview.needsCheck && preview.review.hasFields ? (
            <Alert variant="info">
              <AlertTitle>Some words were filled in for you</AlertTitle>
              <AlertDescription>
                Names and other details below come from this conversation. Check
                them before the email leaves.
              </AlertDescription>
            </Alert>
          ) : null}
          <iframe
            sandbox=""
            srcDoc={preview.review.html}
            title="The email as it will look"
            className="h-96 w-full rounded-md border border-border bg-document-background scheme-light"
          />
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={isSending}
              onClick={reply.closePreview}
            >
              Back to writing
            </Button>
            <Button
              type="button"
              disabled={isSending}
              focusableWhenDisabled={isSending}
              aria-busy={isSending}
              onClick={() => {
                reply.confirm().catch(globalThis.reportError);
              }}
            >
              {isSending ? (
                <Loader2 aria-hidden="true" className="animate-spin" />
              ) : (
                <Send aria-hidden="true" />
              )}
              {isSending ? "Sending" : "Send reply"}
            </Button>
          </DialogFooter>
        </DialogContent>
      ) : null}
    </Dialog>
  );
}
