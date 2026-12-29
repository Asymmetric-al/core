import { DATA_TOOLS_WORDS } from "@asym/api/admin/imports-migration/data-tools-words";
import { PageShell } from "@asym/ui/components/primitives/page-shell";
import { Suspense } from "react";
import type { ReactNode } from "react";

import { OpeningStatus } from "@/features/data-tools/components/opening-page";
import { SectionBar } from "@/features/data-tools/components/section-bar";

export default function DataToolsLayout({ children }: { children: ReactNode }) {
  return (
    <OpeningStatus>
      <PageShell title={DATA_TOOLS_WORDS.name} density="compact">
        <div className="flex flex-col gap-6">
          <Suspense fallback={null}>
            <SectionBar />
          </Suspense>
          {children}
        </div>
      </PageShell>
    </OpeningStatus>
  );
}
