"use client";

import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@asym/ui/components/shadcn/alert-dialog";
import { Button } from "@asym/ui/components/shadcn/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@asym/ui/components/shadcn/dropdown-menu";
import { LockKeyhole, MoreHorizontal } from "lucide-react";
import { useRef, useState } from "react";
import type { RefObject } from "react";
import { toast } from "sonner";

import { useTransferSupportConversation } from "../../hooks/use-support-mutations";
import {
  confirmedSupportTransfer,
  isSupportWriteHeld,
  supportWriteFailure,
} from "../../lib/api-client";
import { supportHubQueryKeys } from "../../lib/query-keys";

const NOT_TRANSFERRED =
  "The conversation may not be transferred. Check it and try again.";

function TransferDialog({
  conversationId,
  opener,
  open,
  onClose,
}: {
  conversationId: string;
  opener: RefObject<HTMLButtonElement | null>;
  open: boolean;
  onClose: () => void;
}) {
  const transfer = useTransferSupportConversation();
  const [failure, setFailure] = useState<string | null>(null);

  const send = async () => {
    setFailure(null);

    try {
      await transfer.mutateAsync(
        { conversationId },
        {
          onSuccess: (_answer, _input, _result, { client }) => {
            const detail = client.getQueryState(
              supportHubQueryKeys.conversation(conversationId),
            );

            if (detail?.error === confirmedSupportTransfer) {
              toast.success("Conversation transferred");
            }

            onClose();
          },
        },
      );
    } catch (error) {
      setFailure(
        isSupportWriteHeld(error)
          ? error.message
          : supportWriteFailure(error, NOT_TRANSFERRED),
      );
    }
  };

  return (
    <AlertDialog
      open={open}
      onOpenChange={(next) => {
        if (!next && !transfer.isPending) {
          onClose();
        }
      }}
      onOpenChangeComplete={(next) => {
        if (!next) {
          setFailure(null);
        }
      }}
    >
      <AlertDialogContent finalFocus={opener}>
        <AlertDialogHeader>
          <AlertDialogTitle>Transfer to Member Care & Seal?</AlertDialogTitle>
          <AlertDialogDescription render={<div />}>
            <div className="flex flex-col gap-2">
              <p>
                Use this for a private or pastoral matter that came to Support.
                All its messages go to the people who receive these for Member
                Care, with its internal notes. Files don’t go along. Only their
                names and sizes do.
              </p>
              <p>
                Saved drafts are sealed too, and nobody can use them any more.
                Text you haven’t saved is lost.
              </p>
              <p>
                It leaves Support right away. Nobody in Support can read it any
                more, you included, and you can’t undo this. Replies to it go to
                Member Care too. The sender is not told.
              </p>
            </div>
          </AlertDialogDescription>
        </AlertDialogHeader>
        {failure === null ? null : (
          <p role="alert" className="text-sm text-destructive">
            {failure}
          </p>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={transfer.isPending}>
            Cancel
          </AlertDialogCancel>
          <Button
            disabled={transfer.isPending}
            onClick={() => {
              send().catch(globalThis.reportError);
            }}
          >
            {transfer.isPending ? "Transferring…" : "Transfer & seal"}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

export function ConversationMoreMenu({
  conversationId,
}: {
  conversationId: string;
}) {
  const opener = useRef<HTMLButtonElement>(null);
  const [asking, setAsking] = useState(false);

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button
              ref={opener}
              type="button"
              variant="outline"
              size="icon-sm"
              aria-label="More actions"
            >
              <MoreHorizontal aria-hidden="true" />
            </Button>
          }
        />
        <DropdownMenuContent align="end">
          <DropdownMenuItem onClick={() => setAsking(true)}>
            <LockKeyhole aria-hidden="true" />
            Transfer to Member Care & Seal
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <TransferDialog
        conversationId={conversationId}
        opener={opener}
        open={asking}
        onClose={() => setAsking(false)}
      />
    </>
  );
}
