import { DATA_TOOLS_WORDS } from "@asym/api/admin/imports-migration/data-tools-words";
import { notFound } from "next/navigation";

import type { Metadata } from "next";

import { DataToolsPage } from "@/features/data-tools/components/data-tools-page";
import {
  dataToolsTitle,
  readDataTools,
  valuesReader,
} from "@/features/data-tools/gate";
import { addedTab } from "@/features/data-tools/open-data-tools";

interface AddedTabProps {
  params: Promise<{ address: string[] }>;
}

export async function generateMetadata({
  params,
}: AddedTabProps): Promise<Metadata> {
  const tab = addedTab(await readDataTools(), (await params).address);

  return await dataToolsTitle(tab?.label ?? DATA_TOOLS_WORDS.name);
}

export default async function Page({ params }: AddedTabProps) {
  const { address } = await params;

  return (
    <DataToolsPage>
      {async (opened) => {
        const tab = addedTab(opened, address);

        if (tab === undefined) {
          notFound();
        }

        return await tab.render(await valuesReader(opened));
      }}
    </DataToolsPage>
  );
}
