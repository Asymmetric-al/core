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

import type { AddressInbox } from "../../lib/address-draft";
import { setupHref } from "../../lib/address-links";
import { NO_NAME } from "../settings/inbox/PeopleChoice";
import { Moment } from "../../../../app/(app)/settings/editor-parts";

export function ChangedBy({
  setup: { changedAt, changedBy },
}: {
  setup: Pick<SupportAddressSetup, "changedAt" | "changedBy">;
}) {
  return (
    <>
      {changedBy ? `Changed by ${changedBy.name ?? NO_NAME}, ` : "Changed "}
      <Moment at={changedAt} />
    </>
  );
}

export function UnfinishedSetups({
  setups,
  inboxes,
}: {
  setups: readonly SupportAddressSetup[];
  inboxes: readonly AddressInbox[];
}) {
  return (
    <section className="flex max-w-3xl flex-col gap-3 wrap-anywhere">
      <h2 id="unfinished-setups" className="text-lg font-semibold">
        Unfinished setups
      </h2>
      <ItemGroup aria-labelledby="unfinished-setups" className="gap-2">
        {setups.map((setup) => {
          const inbox = inboxes.find(({ id }) => id === setup.inboxId);
          const address = setup.publicAddress;

          return (
            <Item key={setup.id} variant="outline">
              <ItemContent className="min-w-0">
                <ItemTitle>{address ?? "No address yet"}</ItemTitle>
                <ItemDescription className="line-clamp-none">
                  {inbox ? `${inbox.name} inbox. ` : "No inbox yet. "}
                  <ChangedBy setup={setup} />
                </ItemDescription>
              </ItemContent>
              <ItemActions>
                <ButtonLink
                  variant="outline"
                  size="sm"
                  render={<Link href={setupHref(setup.id)} />}
                >
                  Continue{" "}
                  <span className="sr-only">
                    {address ? `with ${address}` : "without an address"}
                  </span>
                </ButtonLink>
              </ItemActions>
            </Item>
          );
        })}
      </ItemGroup>
    </section>
  );
}
