import { Skeleton } from "@asym/ui/components/shadcn/skeleton";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import type { ReactNode } from "react";

import { isPermitted, readDataTools } from "../gate";
import type { PermittedDataTools } from "../gate";
import { NoAccess } from "./no-access";

interface DataToolsPageProps {
  children: (opened: PermittedDataTools) => Promise<ReactNode> | ReactNode;
}

async function OpenedDataToolsPage({ children }: DataToolsPageProps) {
  const opened = await readDataTools();

  if (opened === null) {
    notFound();
  }

  return isPermitted(opened) ? await children(opened) : <NoAccess />;
}

export function DataToolsPage({ children }: DataToolsPageProps) {
  return (
    <Suspense fallback={<Skeleton className="h-40 w-full" />}>
      <OpenedDataToolsPage>{children}</OpenedDataToolsPage>
    </Suspense>
  );
}
