import { DATA_TOOLS_WORDS } from "@asym/api/admin/imports-migration/data-tools-words";
import { notFound } from "next/navigation";

import { EmptySection } from "@/features/data-tools/components/empty-section";
import { DataToolsPage } from "@/features/data-tools/components/data-tools-page";
import { dataToolsTitle, readFoundImport } from "@/features/data-tools/gate";

interface ImportPageProps {
  params: Promise<{ importId: string }>;
}

export const generateMetadata = async () =>
  await dataToolsTitle(DATA_TOOLS_WORDS.imports);

export default async function Page({ params }: ImportPageProps) {
  const { importId } = await params;

  return (
    <DataToolsPage>
      {async ({ binding }) => {
        const found = await readFoundImport(importId);

        if (found === undefined) {
          notFound();
        }

        await binding.beforeImportRead?.(found.id);

        return (
          <EmptySection title={found.name}>
            {DATA_TOOLS_WORDS.importEmpty}
          </EmptySection>
        );
      }}
    </DataToolsPage>
  );
}
