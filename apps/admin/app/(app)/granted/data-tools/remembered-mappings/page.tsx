import { DATA_TOOLS_WORDS } from "@asym/api/admin/imports-migration/data-tools-words";
import { LIST_WORDS } from "@asym/api/admin/imports-migration/import-list-words";

import { DataToolsPage } from "@/features/data-tools/components/data-tools-page";
import { dataToolsTitle } from "@/features/data-tools/gate";
import { readHideValues } from "@/features/data-tools/hide-values";
import { Mappings } from "@/features/data-tools/remembered/mappings";

export const generateMetadata = async () =>
  await dataToolsTitle(DATA_TOOLS_WORDS.rememberedMappings);

export default function Page() {
  return (
    <DataToolsPage>
      {async ({ decision, subject }) => {
        const hidden = await readHideValues(subject);

        return (
          <section className="flex min-w-0 flex-col gap-4">
            <h2 className="text-xl font-semibold">
              {DATA_TOOLS_WORDS.rememberedMappings}
            </h2>
            {decision.held.includes("imports.view") ? (
              <Mappings key={hidden ? "hidden" : "shown"} hidden={hidden} />
            ) : (
              <p className="text-sm text-muted-foreground">
                {LIST_WORDS.noListAccess}
              </p>
            )}
          </section>
        );
      }}
    </DataToolsPage>
  );
}
