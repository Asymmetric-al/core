"use client";

import { createContext, use } from "react";
import type { ReactNode } from "react";

import type { ImportIdentity } from "@asym/api/admin/imports-migration/data-tools-area";

export interface ShownIdentity extends Pick<ImportIdentity, "id"> {
  readonly name: string | null;
}

const ShownImport = createContext<ShownIdentity | null>(null);

export function ShownImportProvider({
  children,
  shown,
}: {
  children: ReactNode;
  shown: ShownIdentity | null;
}) {
  return <ShownImport value={shown}>{children}</ShownImport>;
}

export const useShownImport = () => use(ShownImport);
