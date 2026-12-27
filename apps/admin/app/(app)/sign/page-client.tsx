"use client";

import { PageShell } from "@asym/ui/components/primitives/page-shell";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@asym/ui/components/shadcn/empty";
import { PenTool } from "lucide-react";

export default function SignStudioPage() {
  return (
    <PageShell
      title="Sign Studio"
      description="Send documents for signature and keep the signed copies."
      density="compact"
    >
      <div className="rounded-xl border">
        <Empty>
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <PenTool aria-hidden="true" />
            </EmptyMedia>
            <EmptyTitle>Sign Studio is not set up yet</EmptyTitle>
            <EmptyDescription>
              Signature requests, templates and signed documents will appear
              here once a signing service is connected. Until then, keep signed
              copies in your existing signing process.
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      </div>
    </PageShell>
  );
}
