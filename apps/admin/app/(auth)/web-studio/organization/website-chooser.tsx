import {
  webStudioChooserAddress,
  WEB_STUDIO_PATH,
} from "@asym/auth/web-studio";
import { withAppBasePath } from "@asym/database/document-reload";
import { ChooserFrame } from "@asym/ui/components/auth/organization-chooser";
import { OrganizationChoiceForm } from "@asym/ui/components/auth/organization-choice-form";
import { OrganizationChoiceSubmit } from "@asym/ui/components/auth/organization-choice-submit";
import { Alert, AlertDescription } from "@asym/ui/components/shadcn/alert";
import { ButtonLink } from "@asym/ui/components/shadcn/button";

import { chooseWebStudioWebsite } from "./actions";

import type { StudioWebsite } from "@/src/cms/studio-websites";

interface WebsiteChooserProps {
  canSwitchOrganization: boolean;
  currentWebsite?: string | undefined;
  organization: string;
  tenantId: string;
  assignmentId: string;
  next: string;
  refused: boolean;
  websites: readonly StudioWebsite[] | null;
}

export function WebsiteChooser({
  canSwitchOrganization,
  currentWebsite,
  organization,
  tenantId,
  assignmentId,
  next,
  refused,
  websites,
}: WebsiteChooserProps) {
  return (
    <ChooserFrame
      title="Choose a website"
      description={`You’re working in ${organization}. This choice applies to all your Web Studio tabs.`}
    >
      <div className="flex flex-col gap-4">
        {websites === null ? (
          <Alert variant="destructive">
            <AlertDescription>
              Web Studio couldn’t check your websites.
              <ButtonLink href={withAppBasePath(next)} variant="outline">
                Try again
              </ButtonLink>
            </AlertDescription>
          </Alert>
        ) : null}
        {websites?.length === 0 ? (
          <>
            <p>There are no websites to edit in this organization.</p>
            <ButtonLink
              href={withAppBasePath(WEB_STUDIO_PATH)}
              variant="outline"
            >
              Open Web Studio
            </ButtonLink>
          </>
        ) : null}
        {websites && websites.length > 0 ? (
          <>
            {refused ? (
              <Alert variant="destructive">
                <AlertDescription>
                  That website is unavailable. Choose again from the websites
                  below.
                </AlertDescription>
              </Alert>
            ) : null}
            <ul className="flex flex-col gap-2">
              {websites.map(({ id, label }) => (
                <li key={id} aria-current={currentWebsite === id || undefined}>
                  {currentWebsite === id ? (
                    <p className="text-muted-foreground text-sm">
                      Current website
                    </p>
                  ) : null}
                  <OrganizationChoiceForm action={chooseWebStudioWebsite}>
                    <input type="hidden" name="tenant" value={tenantId} />
                    <input
                      type="hidden"
                      name="assignment"
                      value={assignmentId}
                    />
                    <input type="hidden" name="website" value={id} />
                    <input type="hidden" name="next" value={next} />
                    <OrganizationChoiceSubmit>
                      <span className="wrap-anywhere">Open {label}</span>
                    </OrganizationChoiceSubmit>
                  </OrganizationChoiceForm>
                </li>
              ))}
            </ul>
          </>
        ) : null}
        {canSwitchOrganization ? (
          <ButtonLink
            href={withAppBasePath(webStudioChooserAddress(next))}
            variant="ghost"
          >
            Back to organizations
          </ButtonLink>
        ) : null}
      </div>
    </ChooserFrame>
  );
}
