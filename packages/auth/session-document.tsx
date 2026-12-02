import { SessionDocument } from "@asym/database/document-scope";

import { readServerSessionSignal } from "./tenant-server";

import type { ReactNode } from "react";

export async function SignedInDocument({ children }: { children: ReactNode }) {
  return (
    <SessionDocument signal={await readServerSessionSignal()}>
      {children}
    </SessionDocument>
  );
}
