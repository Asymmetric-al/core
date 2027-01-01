import { withAppBasePath } from "@asym/database/document-reload";
import { CircleAlert } from "lucide-react";

import { OrganizationChoiceForm } from "./organization-choice-form";
import type { OrganizationChoiceLoad } from "./organization-choice-form";
import { OrganizationChoiceSubmit } from "./organization-choice-submit";
import { Alert, AlertDescription, AlertTitle } from "../shadcn/alert";
import { ButtonLink } from "../shadcn/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "../shadcn/card";

import type { StaffSubrole } from "@asym/database/types";
import type { ReactNode } from "react";

const SUB_ROLE_LABELS: Record<StaffSubrole, string> = {
  finance: "Finance",
  mobilizer: "Mobilizer",
  development: "Development",
  hr: "HR",
  member_care: "Member care",
};

/** An option that opens the organization at its own address. */
interface LinkOption {
  subRole: StaffSubrole | null;
  href: string;
}

/** An option Web Studio posts: the membership row the person chooses. */
interface FormOption {
  subRole: StaffSubrole | null;
  assignmentId: string;
}

export interface OrganizationChooserOrganization<Option = LinkOption> {
  tenantId: string;
  name: string;
  options: readonly Option[];
}

type OrganizationChooserProps =
  | {
      organizations: readonly OrganizationChooserOrganization[];
      choose?: undefined;
    }
  | {
      organizations: readonly OrganizationChooserOrganization<FormOption>[];
      /**
       * Web Studio (plan 5.2): its organization is one signed cookie for the
       * whole of Web Studio, so each option posts the choice to `action`,
       * which checks it and sets the cookie, then returns to `next`.
       */
      choose: (
        | { action: (formData: FormData) => void | Promise<void> }
        | {
            loadAction: (
              state: OrganizationChoiceLoad,
              formData: FormData,
            ) => Promise<OrganizationChoiceLoad>;
          }
      ) & {
        next: string;
        /** The last choice posted was refused: the chooser says so. */
        refused?: boolean;
        /**
         * The organization a link from Mission Control named, when Web Studio
         * works in another, under another role of it, or in none yet (council
         * on the joined release, JC3; check of the fix lists, JR7). The
         * caller offers it first; the chooser says why it asks.
         */
        cameFrom?: string;
      };
    };

/**
 * An option's name, said once: "Open Acme", or "Acme: Finance", where the
 * role alone would not say which organization (council round 1, A13).
 */
function OptionName({
  organization,
  subRole,
}: {
  organization: string;
  subRole: StaffSubrole | null;
}) {
  return subRole ? (
    <>
      <span className="sr-only">{organization}: </span>
      {SUB_ROLE_LABELS[subRole]}
    </>
  ) : (
    `Open ${organization}`
  );
}

export function ChooserFrame({
  title,
  description,
  children,
}: {
  title: string;
  description?: string;
  children: ReactNode;
}) {
  return (
    <main className="flex min-h-dvh items-center justify-center bg-muted px-4 py-8">
      <Card className="w-full max-w-md">
        <CardHeader className="grid-cols-1">
          <CardTitle>
            <h1 className="text-xl font-semibold tracking-tight wrap-anywhere">
              {title}
            </h1>
          </CardTitle>
          {description ? (
            <CardDescription>{description}</CardDescription>
          ) : null}
        </CardHeader>
        <CardContent>{children}</CardContent>
      </Card>
    </main>
  );
}

/**
 * The chooser when the person's organizations could not be read (council
 * round 1, A9): an alert in the page, with a link that loads the chooser
 * again for the same choice, instead of the app's error page.
 */
function ChoiceForm({
  choose,
  children,
}: {
  choose: NonNullable<OrganizationChooserProps["choose"]>;
  children: ReactNode;
}) {
  return "loadAction" in choose ? (
    <OrganizationChoiceForm action={choose.loadAction}>
      {children}
    </OrganizationChoiceForm>
  ) : (
    <form action={choose.action}>{children}</form>
  );
}

function chooserDescription(
  webStudio: boolean,
  singleOrganization: boolean,
): string {
  if (webStudio) {
    return "Web Studio works in one organization at a time. Your choice applies to every Web Studio tab; pages already open for another organization ask you to reload before they save.";
  }

  return singleOrganization
    ? "You have more than one role here. Pick the one to work in now; you can come back here to switch."
    : "You belong to more than one organization. Each one opens at its own address, so you can keep them in separate tabs.";
}

function ChooserNotice({
  refused,
  cameFrom,
  confirm,
}: {
  refused: boolean;
  cameFrom: string | undefined;
  confirm: boolean;
}) {
  if (refused) {
    return (
      <Alert variant="destructive">
        <AlertTitle>That choice didn’t go through</AlertTitle>
        <AlertDescription>
          {confirm
            ? "Confirm the organization below to continue."
            : "Choose again from the available options below."}
        </AlertDescription>
      </Alert>
    );
  }

  if (cameFrom === undefined || cameFrom === "") {
    return null;
  }

  return (
    <Alert>
      <AlertDescription>
        {`You came from ${cameFrom} in Mission Control. Web Studio asks before it changes the organization or the role it works in.`}
      </AlertDescription>
    </Alert>
  );
}

function OrganizationEntry({
  name,
  showName,
  children,
}: {
  name: string;
  showName: boolean;
  children: ReactNode;
}) {
  return (
    <li className="flex min-w-0 flex-col gap-2 wrap-anywhere">
      {showName ? <h2 className="text-sm font-medium">{name}</h2> : null}
      <ul className="flex flex-col gap-2">{children}</ul>
    </li>
  );
}

/**
 * The organization and assignment chooser (plan 5.2): a person who belongs
 * to several organizations, or holds several staff roles in one, picks where
 * to work. In Mission Control and the missionary workspace each option is a
 * plain link to the organization's own address, so choosing loads a new
 * document: nothing from the previous organization or role stays in the
 * page. In Web Studio each option is a form that sets Web Studio's
 * organization for every Web Studio tab.
 */
export function OrganizationChooser(props: OrganizationChooserProps) {
  const { organizations } = props;
  const only = organizations.length === 1 ? (organizations[0] ?? null) : null;
  const showNames = only === null;

  const confirm = props.choose !== undefined && only?.options.length === 1;

  let title = only
    ? `Choose your role in ${only.name}`
    : "Choose an organization";

  if (confirm) {
    title = only.options[0]?.subRole
      ? `Confirm ${only.name}`
      : "Confirm organization";
  }

  return (
    <ChooserFrame
      title={title}
      description={chooserDescription(props.choose !== undefined, !showNames)}
    >
      <div className="flex flex-col gap-5">
        <ChooserNotice
          refused={props.choose?.refused === true}
          cameFrom={props.choose?.cameFrom}
          confirm={confirm}
        />
        <ul className="flex flex-col gap-5">
          {props.choose === undefined
            ? props.organizations.map((organization) => (
                <OrganizationEntry
                  key={organization.tenantId}
                  name={organization.name}
                  showName={
                    showNames &&
                    organization.options.some(
                      (option) => option.subRole !== null,
                    )
                  }
                >
                  {organization.options.map((option) => (
                    <li key={option.href}>
                      <ButtonLink
                        href={withAppBasePath(option.href)}
                        variant="outline"
                        className="w-full"
                        size="multiline"
                      >
                        <OptionName
                          organization={organization.name}
                          subRole={option.subRole}
                        />
                      </ButtonLink>
                    </li>
                  ))}
                </OrganizationEntry>
              ))
            : props.organizations.map((organization) => (
                <OrganizationEntry
                  key={organization.tenantId}
                  name={organization.name}
                  showName={showNames}
                >
                  {organization.options.map((option) => (
                    <li key={option.assignmentId}>
                      <ChoiceForm choose={props.choose}>
                        <input
                          type="hidden"
                          name="tenant"
                          value={organization.tenantId}
                        />
                        <input
                          type="hidden"
                          name="assignment"
                          value={option.assignmentId}
                        />
                        <input
                          type="hidden"
                          name="next"
                          value={props.choose.next}
                        />
                        <OrganizationChoiceSubmit>
                          <OptionName
                            organization={organization.name}
                            subRole={option.subRole}
                          />
                        </OrganizationChoiceSubmit>
                      </ChoiceForm>
                    </li>
                  ))}
                </OrganizationEntry>
              ))}
        </ul>
        {props.choose ? (
          <ButtonLink
            href={withAppBasePath("/")}
            variant="link"
            size="multiline"
          >
            Back to Mission Control
          </ButtonLink>
        ) : null}
      </div>
    </ChooserFrame>
  );
}

export function OrganizationChooserUnavailable({
  retryHref,
}: {
  retryHref: string;
}) {
  return (
    <ChooserFrame title="Choose an organization">
      <Alert variant="destructive">
        <CircleAlert aria-hidden />
        <AlertTitle>Your organizations could not be loaded</AlertTitle>
        <AlertDescription>
          <p>This is usually brief. Try again in a moment.</p>
          <ButtonLink
            href={withAppBasePath(retryHref)}
            variant="outline"
            size="sm"
            className="mt-2"
          >
            Try again
          </ButtonLink>
        </AlertDescription>
      </Alert>
    </ChooserFrame>
  );
}
