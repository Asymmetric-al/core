import { DATA_TOOLS_WORDS } from "@asym/api/admin/imports-migration/data-tools-words";
import { NEW_IMPORT_WORDS } from "@asym/api/admin/imports-migration/import-words";
import { TenantLink as Link } from "@asym/auth/tenant-navigation";
import { ButtonLink } from "@asym/ui/components/shadcn/button";

import { EmptySection } from "@/features/data-tools/components/empty-section";
import { DataToolsPage } from "@/features/data-tools/components/data-tools-page";
import { dataToolsTitle } from "@/features/data-tools/gate";
import { NEW_IMPORT_ADDRESS } from "@/features/data-tools/tabs";

export const generateMetadata = async () =>
  await dataToolsTitle(DATA_TOOLS_WORDS.imports);

export default function Page() {
  return (
    <DataToolsPage>
      {async ({ area, decision, subject }) => (
        <>
          {decision.held.includes("imports.prepare") &&
          (await area.showsEntry(subject, decision)) ? (
            <ButtonLink
              className="self-start"
              render={<Link href={NEW_IMPORT_ADDRESS} />}
            >
              {NEW_IMPORT_WORDS.title}
            </ButtonLink>
          ) : null}
          <EmptySection title={DATA_TOOLS_WORDS.imports}>
            {DATA_TOOLS_WORDS.importsEmpty}
          </EmptySection>
        </>
      )}
    </DataToolsPage>
  );
}
