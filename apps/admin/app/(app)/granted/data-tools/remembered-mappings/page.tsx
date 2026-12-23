import { DATA_TOOLS_WORDS } from "@asym/api/admin/imports-migration/data-tools-words";

import { EmptySection } from "@/features/data-tools/components/empty-section";
import { DataToolsPage } from "@/features/data-tools/components/data-tools-page";
import { dataToolsTitle } from "@/features/data-tools/gate";

export const generateMetadata = async () =>
  await dataToolsTitle(DATA_TOOLS_WORDS.rememberedMappings);

export default function Page() {
  return (
    <DataToolsPage>
      {() => (
        <EmptySection title={DATA_TOOLS_WORDS.rememberedMappings}>
          {DATA_TOOLS_WORDS.rememberedMappingsEmpty}
        </EmptySection>
      )}
    </DataToolsPage>
  );
}
