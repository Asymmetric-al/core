"use client";

import { useStatusAnnouncer } from "@asym/ui/components/primitives/status-announcer";
import { Button } from "@asym/ui/components/shadcn/button";
import { useState } from "react";
import { toast } from "sonner";

import { hasClipboardWriteText, runDetached } from "../_lib/route-guards";

export function CopyableCode({
  label,
  value,
}: {
  label: string;
  value: string;
}) {
  const announce = useStatusAnnouncer();
  const [copied, setCopied] = useState(false);
  const refused = `Could not copy ${label.toLowerCase()}.`;

  async function handleCopy() {
    const clipboard = globalThis.navigator?.clipboard;

    if (!hasClipboardWriteText(clipboard)) {
      toast.error(refused);

      return;
    }

    try {
      await clipboard.writeText(value);
      setCopied(true);
      announce(`${label} copied`);
      setTimeout(() => {
        setCopied(false);
        announce("");
      }, 1500);
    } catch {
      toast.error(refused);
    }
  }

  return (
    <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border bg-muted/40 px-3 py-2">
      <div className="flex min-w-0 flex-col gap-0.5">
        <span className="text-xs font-medium text-muted-foreground">
          {label}
        </span>
        <code dir="ltr" className="break-all font-mono text-xs text-foreground">
          {value}
        </code>
      </div>
      <Button
        type="button"
        variant="outline"
        size="sm"
        onClick={() => runDetached(handleCopy())}
      >
        {copied ? "Copied" : `Copy ${label.toLowerCase()}`}
      </Button>
    </div>
  );
}
