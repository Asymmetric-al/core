import type { ReactNode } from "react";

import { ShownImportProvider } from "@/features/data-tools/components/import-identity";
import { readDataTools, readFoundImport } from "@/features/data-tools/gate";
import { readHideValues } from "@/features/data-tools/hide-values";

export default async function ImportLayout({
  children,
  params,
}: {
  children: ReactNode;
  params: Promise<{ importId: string }>;
}) {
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
