"use client";

import type { SupportAddressSetup } from "@asym/api/admin/support-hub/address-setup-answers";
import { TenantLink as Link } from "@asym/auth/tenant-navigation";
import { Badge } from "@asym/ui/components/shadcn/badge";
import { ButtonLink } from "@asym/ui/components/shadcn/button";
import { Card, CardContent, CardHeader } from "@asym/ui/components/shadcn/card";

import type { AddressInbox } from "../../lib/address-draft";
import { ADDRESS_START, startHref } from "../../lib/address-links";
import { domainOf } from "../../lib/address-steps";
import { NO_NAME } from "../settings/inbox/PeopleChoice";
import { StageHeading } from "./StageHeading";
import { Moment } from "../../../../app/(app)/settings/editor-parts";

function leftOutside({
  path,
  publicAddress,
  receivingAddress,
}: SupportAddressSetup) {
  if (publicAddress === null || receivingAddress === null) {
    return null;
  }

  if (path === "new") {
    return `Remove the DNS records of ${domainOf(publicAddress)} at your domain provider, if nothing else needs them.`;
  }

  return receivingAddress === publicAddress
    ? null
    : `Turn off the forwarding from ${publicAddress} to ${receivingAddress} in your mail service.`;
}

export function CanceledSetup({
  arrives,
  inboxes,
  setup,
}: {
  arrives: boolean;
  inboxes: readonly AddressInbox[];
  setup: SupportAddressSetup;
}) {
  const { changedAt, changedBy, path, receivingAddress } = setup;
  const task = leftOutside(setup);

  const inbox = inboxes.find(
    ({ id, activeSetupId }) => id === setup.inboxId && activeSetupId === null,
  );

  const way = path === null ? {} : { way: path };

  return (
    <Card className="min-w-0">
      <CardHeader>
        <Badge variant="outline">Canceled</Badge>
        <StageHeading arrives={arrives}>This setup was canceled</StageHeading>
      </CardHeader>
      <CardContent>
        <div className="flex max-w-2xl min-w-0 flex-col items-start gap-4 text-sm leading-relaxed wrap-anywhere">
          <p className="text-muted-foreground">
            {`Canceled by ${changedBy?.name ?? NO_NAME}, `}
            <Moment at={changedAt} />
          </p>
          {task === null ? null : (
            <div className="flex flex-col gap-1">
              <h3 className="font-semibold">Still to do outside Asym</h3>
              <p>{task}</p>
            </div>
          )}
          {receivingAddress === null ? null : (
            <p>
              Mail that arrived during the setup is kept for up to 14 days from
              when it reached Asym. It wasn’t shown in Support. If you set up
              the same address again in that time, it goes along.
            </p>
          )}
          <ButtonLink
            variant="outline"
            render={
              <Link
                href={
                  inbox ? startHref({ ...way, inbox: inbox.id }) : ADDRESS_START
                }
              />
            }
          >
            Set up an address again
          </ButtonLink>
        </div>
      </CardContent>
    </Card>
  );
}
