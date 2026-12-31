import { DATA_TOOLS_WORDS } from "@asym/api/admin/imports-migration/data-tools-words";
import { LIST_WORDS } from "@asym/api/admin/imports-migration/import-list-words";
import { NEW_IMPORT_WORDS } from "@asym/api/admin/imports-migration/import-words";
import { TenantLink as Link } from "@asym/auth/tenant-navigation";
import { ButtonLink } from "@asym/ui/components/shadcn/button";

import { ClearanceNotice } from "@/features/data-tools/components/clearance-notice";
import { DataToolsPage } from "@/features/data-tools/components/data-tools-page";
import { dataToolsTitle } from "@/features/data-tools/gate";
import { readHideValues } from "@/features/data-tools/hide-values";
import { ImportsList } from "@/features/data-tools/imports-list/imports-list";
import { NEW_IMPORT_ADDRESS } from "@/features/data-tools/tabs";

export const generateMetadata = async () =>
  await dataToolsTitle(DATA_TOOLS_WORDS.imports);

export default function Page() {
  return (
    <DataToolsPage>
      {async ({ area, decision, subject }) => (
        <section className="flex min-w-0 flex-col gap-4">
          <h2 className="text-xl font-semibold">{DATA_TOOLS_WORDS.imports}</h2>
          {(await area.needsClearanceNotice(subject, decision)) ? (
            <ClearanceNotice />
          ) : null}
          {decision.held.includes("imports.prepare") &&
          (await area.showsEntry(subject, decision)) ? (
            <ButtonLink
              className="self-start"
              render={<Link href={NEW_IMPORT_ADDRESS} />}
            >
              {NEW_IMPORT_WORDS.title}
            </ButtonLink>
          ) : null}
          {decision.held.includes("imports.view") ? (
            <ImportsList hidden={await readHideValues(subject)} />
          ) : (
            <p className="text-sm text-muted-foreground">
              {LIST_WORDS.noListAccess}
            </p>
          )}
        </section>
      )}
    </DataToolsPage>
  );
}
