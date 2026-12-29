import { Suspense } from "react";
import type { ReactNode } from "react";

import { ShownImportProvider } from "@/features/data-tools/components/import-identity";
import { OpeningPage } from "@/features/data-tools/components/opening-page";
import { readDataTools, readFoundImport } from "@/features/data-tools/gate";
import { readHideValues } from "@/features/data-tools/hide-values";

interface ImportLayoutProps {
  children: ReactNode;
  params: Promise<{ importId: string }>;
}

async function NamedImport({ children, params }: ImportLayoutProps) {
  const { importId } = await params;
  const found = await readFoundImport(importId);
  const opened = await readDataTools();

  const hidden = opened !== null && (await readHideValues(opened.subject));

  return (
    <ShownImportProvider
      shown={
        found === undefined
          ? null
          : { id: found.id, name: hidden ? null : found.name }
      }
    >
      {children}
    </ShownImportProvider>
  );
}

export default function ImportLayout(props: ImportLayoutProps) {
  return (
    <Suspense fallback={<OpeningPage />}>
      <NamedImport {...props} />
    </Suspense>
  );
}
