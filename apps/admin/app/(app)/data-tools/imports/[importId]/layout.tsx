import type { ReactNode } from "react";

import { ShownImportProvider } from "@/features/data-tools/components/import-identity";
import { readFoundImport } from "@/features/data-tools/gate";

export default async function ImportLayout({
  children,
  params,
}: {
  children: ReactNode;
  params: Promise<{ importId: string }>;
}) {
  const { importId } = await params;
  const found = await readFoundImport(importId);

  return found === undefined ? (
    children
  ) : (
    <ShownImportProvider shown={found}>{children}</ShownImportProvider>
  );
}
