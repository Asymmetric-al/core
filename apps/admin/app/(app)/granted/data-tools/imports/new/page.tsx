import { NEW_IMPORT_WORDS } from "@asym/api/admin/imports-migration/import-words";
import { notFound } from "next/navigation";

import { DataToolsPage } from "@/features/data-tools/components/data-tools-page";
import { dataToolsTitle } from "@/features/data-tools/gate";
import { NewImport } from "@/features/data-tools/import-page/new-import";

export const generateMetadata = async () =>
  await dataToolsTitle(NEW_IMPORT_WORDS.title);

export default function Page() {
  return (
    <DataToolsPage>
      {({ decision }) => {
        if (!decision.held.includes("imports.prepare")) {
          notFound();
        }

        return (
          <section className="flex flex-col gap-4">
            <h2 className="text-xl font-semibold">{NEW_IMPORT_WORDS.title}</h2>
            <NewImport />
          </section>
        );
      }}
    </DataToolsPage>
  );
}
