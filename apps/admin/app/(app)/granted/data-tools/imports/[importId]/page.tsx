import { DATA_TOOLS_WORDS } from "@asym/api/admin/imports-migration/data-tools-words";
import { Skeleton } from "@asym/ui/components/shadcn/skeleton";
import { notFound } from "next/navigation";
import { Suspense } from "react";

import { DataToolsPage } from "@/features/data-tools/components/data-tools-page";
import { dataToolsTitle, readFoundImport } from "@/features/data-tools/gate";
import { readHideValues } from "@/features/data-tools/hide-values";
import { ImportPage } from "@/features/data-tools/import-page/import-page";
import { StreamedStatus } from "@/features/data-tools/import-page/streamed-status";

interface ImportPageProps {
  params: Promise<{ importId: string }>;
}

export const generateMetadata = async () =>
  await dataToolsTitle(DATA_TOOLS_WORDS.imports);

export default async function Page({ params }: ImportPageProps) {
  const { importId } = await params;

  return (
    <DataToolsPage>
      {async ({ binding, subject, readStatus }) => {
        const found = await readFoundImport(importId);

        if (found === undefined) {
          notFound();
        }

        await binding.beforeImportRead?.(found.id);

        const hidden = await readHideValues(subject);

        return (
          <ImportPage
            importId={found.id}
            hidden={hidden}
            name={hidden ? null : found.name}
            streamed={
              <Suspense fallback={<Skeleton className="h-12 w-48" />}>
                <StreamedStatus
                  read={async () => await readStatus(subject, found.id)}
                />
              </Suspense>
            }
          />
        );
      }}
    </DataToolsPage>
  );
}
