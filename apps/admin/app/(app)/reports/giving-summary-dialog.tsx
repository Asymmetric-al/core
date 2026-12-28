"use client";

import { DataGridRefreshNotice } from "@asym/ui/components/data-grid-panel";
import { Button } from "@asym/ui/components/shadcn/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@asym/ui/components/shadcn/dialog";
import { focusOn, useFocusHandoff } from "@asym/ui/hooks";
import { ClipboardList, Copy } from "lucide-react";
import { useId, useRef, useState } from "react";

import { runDetached } from "../_lib/route-guards";

type CopyState = "idle" | "copied" | "failed";

/**
 * The report's giving summary as plain text, ready to paste into an email or
 * a board report. The text stays on screen and selectable, so a failed copy
 * still leaves staff a way to take it.
 */
export function GivingSummaryDialog({
  text,
  open,
  onOpenChange,
  refreshFailed = false,
  onRetry,
  copyDisabledReason = null,
}: {
  text: string;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  refreshFailed?: boolean;
  onRetry?: () => void;
  copyDisabledReason?: string | null;
}) {
  const copyReasonId = useId();
  const copyButtonRef = useRef<HTMLButtonElement>(null);

  const refreshNoticeView = useFocusHandoff(() =>
    focusOn(copyButtonRef.current),
  );

  const [copyState, setCopyState] = useState<CopyState>("idle");
  const copyDisabled = copyDisabledReason !== null;

  if (copyDisabled && copyState !== "idle") {
    setCopyState("idle");
  }

  const lines = text.split("\n");

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopyState("copied");
    } catch {
      setCopyState("failed");
    }
  };

  let copyStatusMessage = "";

  if (copyState === "copied") {
    copyStatusMessage = "Copied";
  } else if (copyState === "failed") {
    copyStatusMessage = "Couldn't copy. Select the text above instead.";
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (nextOpen) {
          setCopyState("idle");
        }

        onOpenChange?.(nextOpen);
      }}
    >
      <DialogTrigger
        render={
          <Button variant="outline" size="sm">
            <ClipboardList aria-hidden="true" />
            Summary
          </Button>
        }
      />
      <DialogContent scrollable>
        <DialogHeader>
          <DialogTitle>Giving summary</DialogTitle>
          <DialogDescription>
            Plain text from this report, to paste into an email or a board
            report.
          </DialogDescription>
        </DialogHeader>
        {refreshFailed ? (
          <div key="giving-summary-refresh-notice" ref={refreshNoticeView}>
            <DataGridRefreshNotice
              className="px-0"
              error={{
                title: "Couldn’t refresh this report",
                message:
                  "These are the last loaded figures. They may be out of date.",
                onRetry,
              }}
            />
          </div>
        ) : null}
        <div className="flex flex-col gap-1.5 rounded-lg border bg-muted/30 p-3 text-sm text-foreground select-text">
          {/* Lines are fixed in order and can repeat, so position is the
              stable key. */}
          {lines.map((line, index) => (
            <p
              key={`summary-line-${index}`}
              className={index === 0 ? "font-medium" : undefined}
            >
              {line}
            </p>
          ))}
        </div>
        <DialogFooter>
          <span
            id={copyDisabledReason ? copyReasonId : undefined}
            role="status"
            className="me-auto self-center text-sm text-muted-foreground"
          >
            {copyDisabledReason ?? copyStatusMessage}
          </span>
          <DialogClose render={<Button variant="outline">Close</Button>} />
          <Button
            ref={copyButtonRef}
            disabled={copyDisabled}
            focusableWhenDisabled
            aria-describedby={copyDisabledReason ? copyReasonId : undefined}
            onClick={() => {
              if (!copyDisabled) {
                runDetached(copy());
              }
            }}
          >
            <Copy aria-hidden="true" />
            Copy summary
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
