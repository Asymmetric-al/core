import { withAppBasePath } from "@asym/database/document-reload";
import { OrganizationChoiceSubmit } from "@asym/ui/components/auth/organization-choice-submit";
import { ButtonLink } from "@asym/ui/components/shadcn/button";
import {
  Empty,
  EmptyContent,
  EmptyHeader,
  EmptyTitle,
} from "@asym/ui/components/shadcn/empty";

import { openLinkedWebsite } from "./actions";
import { StudioLayout } from "@/src/cms-ui/web-studio/shell/studio-layout";

import type { StudioWebsite } from "@/src/cms/studio-websites";

const titles = {
  pages: { kind: "page", back: "Back to pages" },
  navigation: { kind: "menu", back: "Back to menus" },
  forms: { kind: "form", back: "Back to forms" },
};

export function LinkedWebsite({
  tenantId,
  assignmentId,
  website,
  documentId,
  collection,
  preview = false,
}: {
  tenantId: string;
  assignmentId: string;
  website: StudioWebsite;
  documentId: string;
  collection: keyof typeof titles;
  preview?: boolean;
}) {
  const list = `/web-studio/collections/${collection}`;
  const target = preview ? `/web-studio/preview/${collection}` : list;
  const { kind, back } = titles[collection];

  return (
    <StudioLayout currentLabel="Another website">
      <Empty className="py-16">
        <EmptyHeader>
          <EmptyTitle>
            <h1 className="wrap-anywhere">
              This {kind} belongs to another website: {website.label}.
            </h1>
          </EmptyTitle>
        </EmptyHeader>
        <EmptyContent>
          <form action={openLinkedWebsite}>
            <input type="hidden" name="tenant" value={tenantId} />
            <input type="hidden" name="assignment" value={assignmentId} />
            <input type="hidden" name="website" value={website.id} />
            <input
              type="hidden"
              name="next"
              value={`${target}/${documentId}`}
            />
            <OrganizationChoiceSubmit>Switch to it</OrganizationChoiceSubmit>
          </form>
          <ButtonLink href={withAppBasePath(list)} variant="ghost">
            {back}
          </ButtonLink>
        </EmptyContent>
      </Empty>
    </StudioLayout>
  );
}
