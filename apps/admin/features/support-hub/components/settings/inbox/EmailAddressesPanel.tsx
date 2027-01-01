"use client";

import type { SupportAddressSetup } from "@asym/api/admin/support-hub/address-setup-answers";
import { TenantLink as Link } from "@asym/auth/tenant-navigation";
import { ButtonLink } from "@asym/ui/components/shadcn/button";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemTitle,
} from "@asym/ui/components/shadcn/item";

import { useSupportAddressDesk } from "../../../hooks/use-support-address";
import type { AddressInbox, OpenAddressDesk } from "../../../lib/address-draft";
import {
  ADDRESS_START,
  setupHref,
  startHref,
} from "../../../lib/address-links";
import { SettingsListState } from "../SettingsListState";
import { SettingsPanel } from "../SettingsPanel";

interface AddressRow {
  key: string;
  name: string;
  about: string;
  next: { label: string; about: string; href: string } | null;
}

const unfinished = (setup: SupportAddressSetup) =>
  `${setup.publicAddress ?? "No address yet"}. Its setup isn’t finished.`;

function inboxRow(
  { activeSetupId, address, id, name }: AddressInbox,
  { canStart, setups }: OpenAddressDesk,
): AddressRow {
  const row = { key: id, name };
  const setup = setups.find(({ inboxId }) => inboxId === id);

  if (setup) {
    return {
      ...row,
      about: unfinished(setup),
      next: {
        label: "Continue",
        about: `setting up ${name}`,
        href: setupHref(setup.id),
      },
    };
  }

  if (address !== null && activeSetupId !== null) {
    return {
      ...row,
      about: address,
      next: {
        label: "Email settings",
        about: `for ${name}`,
        href: setupHref(activeSetupId, "settings"),
      },
    };
  }

  if (address !== null) {
    return {
      ...row,
      about: `${address}. It was set up before this list existed, and it works as it did.`,
      next: canStart
        ? {
            label: "Set up this address",
            about: `for ${name}`,
            href: startHref({ way: "existing", inbox: id }),
          }
        : null,
    };
  }

  return {
    ...row,
    about: "No email address yet.",
    next: canStart
      ? {
          label: "Set up an address",
          about: `for ${name}`,
          href: startHref({ inbox: id }),
        }
      : null,
  };
}

const withoutInbox = (setup: SupportAddressSetup): AddressRow => ({
  key: setup.id,
  name: "No inbox yet",
  about: unfinished(setup),
  next: {
    label: "Continue",
    about: "without an inbox",
    href: setupHref(setup.id),
  },
});

function AddressList({ rows }: { rows: AddressRow[] }) {
  return (
    <div className="wrap-anywhere">
      <ItemGroup aria-label="Email addresses" className="gap-2">
        {rows.map(({ about, key, name, next }) => (
          <Item key={key} variant="outline" size="sm">
            <ItemContent className="min-w-0">
              <ItemTitle>{name}</ItemTitle>
              <ItemDescription>{about}</ItemDescription>
            </ItemContent>
            {next ? (
              <ItemActions>
                <ButtonLink
                  variant="outline"
                  size="sm"
                  render={<Link href={next.href} />}
                >
                  {next.label} <span className="sr-only">{next.about}</span>
                </ButtonLink>
              </ItemActions>
            ) : null}
          </Item>
        ))}
      </ItemGroup>
    </div>
  );
}

function hasSomething({ canStart, inboxes, setups }: OpenAddressDesk) {
  return (
    canStart ||
    setups.length > 0 ||
    inboxes.some(({ activeSetupId }) => activeSetupId !== null)
  );
}

export function EmailAddressesPanel() {
  const { data: desk, isError, isLoading, refetch } = useSupportAddressDesk();

  if (desk && !(desk.allowed && hasSomething(desk))) {
    return null;
  }

  const rows = desk?.allowed
    ? [
        ...desk.inboxes.map((inbox) => inboxRow(inbox, desk)),
        ...desk.setups
          .filter(({ inboxId }) => inboxId === null)
          .map(withoutInbox),
      ]
    : [];

  return (
    <SettingsPanel
      title="Email addresses"
      description="Where people write to each inbox."
      actions={
        desk?.allowed && desk.canStart ? (
          <ButtonLink size="sm" render={<Link href={ADDRESS_START} />}>
            Set up an email address
          </ButtonLink>
        ) : undefined
      }
    >
      <SettingsListState
        noun="the email addresses"
        isLoading={isLoading}
        isError={isError}
        itemCount={desk ? 1 : 0}
        onRetry={refetch}
      >
        {rows.length > 0 ? (
          <AddressList rows={rows} />
        ) : (
          <p className="text-sm text-foreground">
            There is no inbox yet. You can add one while you set up an address.
          </p>
        )}
      </SettingsListState>
    </SettingsPanel>
  );
}
