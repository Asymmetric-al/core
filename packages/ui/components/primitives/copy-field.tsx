"use client";

import { CheckIcon, CopyIcon } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";

import { useStatusAnnouncer } from "./status-announcer";
import { runDetached } from "../../lib/detached";
import { Button } from "../shadcn/button";

const COPIED_MS = 2000;

const REFUSED =
  "Your browser didn’t allow copying. The text is selected, so you can copy it with your keyboard or its menu.";

interface Outcome {
  readonly value: string;
  readonly isCopied: boolean;
}

async function writeToClipboard(value: string) {
  try {
    await navigator.clipboard.writeText(value);

    return true;
  } catch {
    return false;
  }
}

export function CopyField({
  action,
  label,
  multiline = false,
  value,
}: {
  action?: string;
  label: string;
  multiline?: boolean;
  value: string;
}) {
  const labelId = useId();
  const text = useRef<HTMLElement>(null);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const announce = useStatusAnnouncer();

  useEffect(() => {
    const timer = outcome?.isCopied
      ? setTimeout(() => setOutcome(null), COPIED_MS)
      : undefined;

    return () => clearTimeout(timer);
  }, [outcome]);

  const copy = async () => {
    const isCopied = await writeToClipboard(value);
    setOutcome({ value, isCopied });

    if (!isCopied && text.current) {
      document.getSelection()?.selectAllChildren(text.current);
    }

    announce("");
    announce(isCopied ? `${label} copied.` : REFUSED);
  };

  const shown = outcome?.value === value ? outcome : null;
  const Text = multiline ? "p" : "code";
  const Icon = shown?.isCopied ? CheckIcon : CopyIcon;

  return (
    <div
      role="group"
      aria-labelledby={labelId}
      className="flex min-w-0 flex-wrap items-center justify-between gap-2 rounded-md border bg-muted/40 px-3 py-2"
    >
      <div className="flex min-w-0 flex-col gap-0.5">
        <p id={labelId} className="text-xs font-medium text-muted-foreground">
          {label}
        </p>
        <Text
          ref={(node: HTMLElement | null) => {
            text.current = node;
          }}
          dir={multiline ? "auto" : "ltr"}
          className={
            multiline
              ? "text-sm wrap-anywhere whitespace-pre-wrap text-foreground"
              : "font-mono text-sm break-all text-foreground"
          }
        >
          {value}
        </Text>
        {shown && !shown.isCopied ? (
          <p className="text-sm text-foreground">{REFUSED}</p>
        ) : null}
      </div>
      <Button
        type="button"
        variant="outline"
        size="sm"
        onClick={() => runDetached(copy())}
      >
        <Icon aria-hidden="true" />
        {shown?.isCopied ? "Copied" : (action ?? "Copy")}
        {action ? null : (
          <>
            {" "}
            <span className="sr-only">{label}</span>
          </>
        )}
      </Button>
    </div>
  );
}
