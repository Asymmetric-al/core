import { loadWebStudioOrganizationChoices } from "@asym/api/auth/organization-choices";
import { bindSignedInDocument } from "@asym/auth/session-document";
import { redirectInTenant } from "@asym/auth/tenant-server";
import {
  safeWebStudioNext,
  WEB_STUDIO_FROM_PARAM,
  WEB_STUDIO_REFUSED_PARAM,
  webStudioChooserAddress,
} from "@asym/auth/web-studio";
import { isServeUnderPathsEnabled } from "@asym/database/document-reload";
import { AuthScreenSkeleton } from "@asym/ui/components/auth/AuthScreenSkeleton";
import { OrganizationChooser } from "@asym/ui/components/auth/organization-chooser";
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@asym/ui/components/shadcn/alert";
import { connection } from "next/server";
import { Suspense } from "react";
import type { ComponentProps } from "react";

import {
  chooseWebStudioOrganization,
  chooseWebStudioOrganizationToLoad,
} from "./actions";
import { WebsiteChooser } from "./website-chooser";

import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Choose an organization or website",
};

type WebStudioOrganizationPageProps = {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

function first(value: string | string[] | undefined): string | null {
  return (Array.isArray(value) ? value[0] : value) ?? null;
}

async function Choices({ searchParams }: WebStudioOrganizationPageProps) {
  // Request time first: the session read below must never run while the
  // static shell is prerendered.
  await connection();
  const params = await searchParams;
  const next = safeWebStudioNext(first(params.next));
  const choices = await loadWebStudioOrganizationChoices();

  if (choices.kind === "signed_out") {
    // Back to this choice, and then to the page, once signed in.
    return await redirectInTenant(
      `/login?next=${encodeURIComponent(webStudioChooserAddress(next))}`,
    );
  }

  if (choices.kind === "unavailable") {
    return await bindSignedInDocument(
      <main className="flex min-h-dvh items-center justify-center bg-muted px-4 py-8">
        <div className="w-full max-w-md">
          <Alert variant="destructive">
            <AlertTitle>Your organizations didn’t load</AlertTitle>
            <AlertDescription>
              Reload the page to try again. Web Studio opens once it knows which
              organization you work in.
            </AlertDescription>
          </Alert>
        </div>
      </main>,
    );
  }

  if (choices.organizations.length === 0) {
    return await redirectInTenant("/no-access");
  }

  const refused = first(params[WEB_STUDIO_REFUSED_PARAM]) === "1";

  if (first(params.website) === "1") {
    const { decideWebStudioRequest } =
      await import("@/src/cms/web-studio-access");

    const { decision, siteId } = await decideWebStudioRequest();

    if (decision?.kind !== "allow") {
      return await redirectInTenant(
        webStudioChooserAddress(next, { refused: true }),
      );
    }

    const { assignment } = decision;

    const organization = choices.organizations.find(
      (entry) =>
        entry.tenantId === assignment.tenantId &&
        entry.options.some(
          (option) => option.assignmentId === assignment.assignmentId,
        ),
    );

    if (!organization) {
      return await redirectInTenant(
        webStudioChooserAddress(next, { refused: true }),
      );
    }

    const { readServerWebsites } = await import("@/src/cms/website-directory");

    return await bindSignedInDocument(
      <WebsiteChooser
        canSwitchOrganization={
          choices.organizations.length > 1 || organization.options.length > 1
        }
        currentWebsite={siteId}
        organization={organization.name}
        tenantId={assignment.tenantId}
        assignmentId={assignment.assignmentId}
        next={next}
        refused={refused}
        websites={await readServerWebsites(assignment)}
      />,
    );
  }

  // A link from Mission Control named this organization, and Web Studio
  // works in another or in none yet (JC3): offered first, and said why. Only
  // one the person holds a staff row in; the link chose nothing.
  const cameFrom = isServeUnderPathsEnabled()
    ? undefined
    : choices.organizations.find(
        (organization) =>
          organization.tenantId === first(params[WEB_STUDIO_FROM_PARAM]),
      );

  const organizations = cameFrom
    ? [cameFrom, ...choices.organizations.filter((o) => o !== cameFrom)]
    : choices.organizations;

  const choose: NonNullable<
    ComponentProps<typeof OrganizationChooser>["choose"]
  > = isServeUnderPathsEnabled()
    ? {
        loadAction: chooseWebStudioOrganizationToLoad,
        next,
        refused,
      }
    : {
        action: chooseWebStudioOrganization,
        next,
        refused,
      };

  if (cameFrom) {
    choose.cameFrom = cameFrom.name;
  }

  // Shown even with one option: a person whose earlier choice no longer
  // holds confirms the one that is left, so nothing is ever picked for them.
  return await bindSignedInDocument(
    <OrganizationChooser organizations={organizations} choose={choose} />,
  );
}

/**
 * The organization choice inside Web Studio (plan 5.2, "One stated exception:
 * Web Studio"; AL-2675). The admin proxy and the Web Studio layout send a
 * person here when they hold staff rows in more than one place and no usable
 * choice is set, and the Studio chrome links here to switch. It sits outside
 * Payload's layout, which needs an organization to render, but under
 * `/web-studio`, where the cookie it sets belongs. Stream: the person's
 * memberships are request-time data.
 */
export default function WebStudioOrganizationPage({
  searchParams,
}: WebStudioOrganizationPageProps) {
  return (
    <Suspense
      fallback={<AuthScreenSkeleton label="Loading your organizations" />}
    >
      <Choices searchParams={searchParams} />
    </Suspense>
  );
}
