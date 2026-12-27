import { notFound } from "next/navigation";
import type { ReactNode } from "react";

import { isPermitted, readDataTools } from "../gate";
import type { PermittedDataTools } from "../gate";
import { NoAccess } from "./no-access";

export async function DataToolsPage({
  children,
}: {
  children: (opened: PermittedDataTools) => Promise<ReactNode> | ReactNode;
}) {
  const opened = await readDataTools();

  if (opened === null) {
    notFound();
  }

  return isPermitted(opened) ? await children(opened) : <NoAccess />;
}
