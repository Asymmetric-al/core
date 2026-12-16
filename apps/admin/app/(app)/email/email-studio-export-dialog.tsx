"use client";

import { Button } from "@asym/ui/components/shadcn/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@asym/ui/components/shadcn/dialog";
import { ScrollArea } from "@asym/ui/components/shadcn/scroll-area";
import {
  Check,
  Copy,
  Download,
  FileCode,
  Layers,
  Sparkles,
} from "lucide-react";

import type { EmailStudioFullConfig } from "@asym/config/email-studio";

export interface EmailStudioExportDialogProps {
  studioConfig: EmailStudioFullConfig | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  exportedHtml: string;
  copiedHtml: boolean;
  onCopyHtml: () => void;
  onDownloadHtml: () => void;
}

export function EmailStudioExportDialog({
  studioConfig,
  open,
  onOpenChange,
  exportedHtml,
  copiedHtml,
  onCopyHtml,
  onDownloadHtml,
}: EmailStudioExportDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent scrollable className="sm:w-11/12 sm:max-w-225">
        <DialogHeader>
          <div className="flex items-center gap-2">
            <FileCode className="size-5" />
            <DialogTitle>Exported HTML</DialogTitle>
          </div>
          <DialogDescription>
            Copy the HTML below or download as a file. The export includes
            inline CSS
            {studioConfig?.export.minifyHtml ? " and minification" : ""}.
          </DialogDescription>
        </DialogHeader>
        <div className="flex flex-1 flex-col gap-3 overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-sm text-muted-foreground">
              <Sparkles className="size-4" />
              {exportedHtml.length.toLocaleString()} characters
              {studioConfig?.export.minifyHtml ? " · minified" : ""}
            </div>
            <div className="flex gap-2">
              <Button variant="outline" size="sm" onClick={onCopyHtml}>
                {copiedHtml ? (
                  <>
                    <Check data-icon="inline-start" />
                    Copied
                  </>
                ) : (
                  <>
                    <Copy data-icon="inline-start" />
                    Copy HTML
                  </>
                )}
              </Button>
              <Button size="sm" onClick={onDownloadHtml}>
                <Download data-icon="inline-start" />
                Download
              </Button>
            </div>
          </div>
          <div className="relative flex-1 overflow-hidden rounded-lg border bg-muted/30">
            <ScrollArea
              className="h-100"
              scrollbars="both"
              viewportProps={{
                role: "region",
                "aria-label": "HTML preview",
                tabIndex: 0,
                className:
                  "p-4 text-xs leading-relaxed focus-visible:outline-2 focus-visible:outline-ring",
              }}
            >
              <pre>
                <code>{exportedHtml.slice(0, 3000)}</code>
              </pre>
            </ScrollArea>
            {exportedHtml.length > 3000 ? (
              <div className="border-t p-3 text-center text-xs text-muted-foreground">
                <Layers aria-hidden="true" className="mr-1 inline size-3" />
                The preview shows the first 3,000 characters. Copy or download
                for the full HTML.
              </div>
            ) : null}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
