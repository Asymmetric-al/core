import { loadSupportContacts } from "@asym/api/admin/support/loaders";
import { TenantLink as Link } from "@asym/auth/tenant-navigation";
import { PageShell } from "@asym/ui/components/primitives/page-shell";
import { Button, buttonVariants } from "@asym/ui/components/shadcn/button";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@asym/ui/components/shadcn/card";
import {
  Empty,
  EmptyHeader,
  EmptyTitle,
  EmptyDescription,
} from "@asym/ui/components/shadcn/empty";
import { Input } from "@asym/ui/components/shadcn/input";
import { Label } from "@asym/ui/components/shadcn/label";
import { Suspense } from "react";

import { shouldRethrowSupportLoadError } from "../../../../features/support-hub/components/workspace/support-load-error";
import { SupportLoadErrorState } from "../../../../features/support-hub/components/workspace/SupportLoadErrorState";

type Props = { searchParams?: Promise<{ search?: string | string[] }> };

async function ContactsContent({ searchParams }: Props) {
  let contacts;
  let params;

  try {
    [contacts, params] = await Promise.all([
      loadSupportContacts(),
      searchParams,
    ]);
  } catch (error) {
    if (shouldRethrowSupportLoadError(error)) {
      throw error;
    }

    return (
      <PageShell
        title="Support contacts"
        description="Saved contacts in your organization."
      >
        <SupportLoadErrorState
          title="Support contacts couldn’t be loaded"
          description="Support contacts are temporarily unavailable. Try again in a moment."
        />
      </PageShell>
    );
  }

  const rawSearch = params?.search;

  const search =
    (Array.isArray(rawSearch) ? rawSearch[0] : rawSearch)?.trim() ?? "";

  const query = search.toLocaleLowerCase();

  const matches = contacts.filter((contact) =>
    [contact.name, contact.email, contact.organization].some((value) =>
      value?.toLocaleLowerCase().includes(query),
    ),
  );

  return (
    <PageShell
      title="Support contacts"
      description="Saved contacts in your organization."
    >
      <form method="get" className="mb-4 flex flex-wrap items-end gap-3">
        <div className="flex min-w-0 grow basis-44 flex-col gap-2 sm:max-w-sm">
          <Label htmlFor="support-contact-search">Search contacts</Label>
          <Input
            id="support-contact-search"
            name="search"
            defaultValue={search}
          />
        </div>
        <Button type="submit">Search</Button>
      </form>
      <p role="status" className="mb-4 text-sm text-muted-foreground">
        Showing {matches.length} of {contacts.length} contacts
      </p>
      {matches.length ? (
        <div className="grid grid-cols-1 gap-4 wrap-anywhere md:grid-cols-2">
          {matches.map((contact) => (
            <Card className="min-w-0" key={contact.id}>
              <CardHeader>
                <CardTitle>{contact.name}</CardTitle>
              </CardHeader>
              <CardContent className="space-y-3">
                <p>{contact.email}</p>
                <p>{contact.organization}</p>
                <div className="flex flex-wrap items-center gap-2">
                  <Link
                    className={buttonVariants({
                      variant: "outline",
                      size: "sm",
                    })}
                    href={`/support/tickets?search=${encodeURIComponent(
                      contact.email || contact.name,
                    )}`}
                  >
                    View tickets
                  </Link>
                  {contact.email ? (
                    <Link
                      className={buttonVariants({
                        variant: "ghost",
                        size: "sm",
                      })}
                      href={`/crm?email=${encodeURIComponent(contact.email)}`}
                    >
                      Find in CRM
                    </Link>
                  ) : null}
                </div>
              </CardContent>
            </Card>
          ))}
        </div>
      ) : (
        <Empty>
          <EmptyHeader>
            <EmptyTitle>
              {contacts.length
                ? "No contacts match your search"
                : "No saved contacts yet"}
            </EmptyTitle>
            <EmptyDescription>
              {contacts.length
                ? "Try another name, email, or organization."
                : "Saved support contacts will appear here."}
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      )}
    </PageShell>
  );
}

export default function SupportContactsPage(props: Props) {
  return (
    <Suspense fallback={<p role="status">Loading contacts…</p>}>
      <ContactsContent {...props} />
    </Suspense>
  );
}

export const metadata = { title: "Support contacts" };
