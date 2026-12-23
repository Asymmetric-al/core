"use client";

import { createContext, use } from "react";
import type { ReactNode } from "react";

import type { ImportIdentity } from "@asym/api/admin/imports-migration/data-tools-area";

const ShownImport = createContext<ImportIdentity | null>(null);

export function ShownImportProvider({
  children,
  shown,
}: {
  children: ReactNode;
  shown: ImportIdentity | null;
}) {
  return <ShownImport value={shown}>{children}</ShownImport>;
}

export const useShownImport = () => use(ShownImport);
