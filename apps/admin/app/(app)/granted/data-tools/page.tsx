import { redirectInTenant } from "@asym/auth/tenant-server";

import type { Metadata } from "next";

import { DataToolsPage } from "@/features/data-tools/components/data-tools-page";

import { IMPORTS_ADDRESS } from "@/features/data-tools/tabs";

export const metadata: Metadata = { title: "Data Tools" };

export default function Page() {
  return (
    <DataToolsPage>
      {async () => await redirectInTenant(IMPORTS_ADDRESS)}
    </DataToolsPage>
  );
}
