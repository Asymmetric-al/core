import { DATA_TOOLS_WORDS } from "@asym/api/admin/imports-migration/data-tools-words";
import { PAGE_WORDS } from "@asym/api/admin/imports-migration/import-words";
import { notFound } from "next/navigation";

import { DataToolsPage } from "@/features/data-tools/components/data-tools-page";
import { dataToolsTitle, readFoundImport } from "@/features/data-tools/gate";
import { readHideValues } from "@/features/data-tools/hide-values";
import { ImportSteps } from "@/features/data-tools/import-page/import-steps";

interface ImportPageProps {
  params: Promise<{ importId: string }>;
}

export const generateMetadata = async () =>
  await dataToolsTitle(DATA_TOOLS_WORDS.imports);

export default async function Page({ params }: ImportPageProps) {
  const { importId } = await params;

  return (
    <DataToolsPage>
      {async ({ binding, subject }) => {
        const found = await readFoundImport(importId);

        if (found === undefined) {
          notFound();
        }

        await binding.beforeImportRead?.(found.id);

        const hidden = await readHideValues(subject);

        return (
          <section className="flex flex-col gap-4">
            <h2 className="text-xl font-semibold wrap-anywhere">
              {hidden ? PAGE_WORDS.hiddenName : found.name}
            </h2>
            <ImportSteps
              key={hidden ? "hidden" : "shown"}
              importId={found.id}
              hidden={hidden}
            />
          </section>
        );
      }}
    </DataToolsPage>
  );
}
