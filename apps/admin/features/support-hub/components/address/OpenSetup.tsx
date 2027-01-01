"use client";

import { TenantLink as Link } from "@asym/auth/tenant-navigation";
import { ButtonLink } from "@asym/ui/components/shadcn/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@asym/ui/components/shadcn/empty";
import type { ReactNode } from "react";

import {
  useSupportAddressDesk,
  useSupportAddressDetails,
} from "../../hooks/use-support-address";
import type { OpenAddressDesk } from "../../lib/address-draft";
import { ADDRESS_START } from "../../lib/address-links";
import type { OpenAddressDetails } from "../../lib/address-steps";
import { SettingsListState } from "../settings/SettingsListState";
import { AdministratorsOnly } from "./AdministratorsOnly";

export interface OpenedSetup {
  readonly desk: OpenAddressDesk;
  readonly details: OpenAddressDetails;
}

function NotFound() {
  return (
    <Empty>
      <EmptyHeader>
        <EmptyTitle>This setup isn’t here</EmptyTitle>
        <EmptyDescription>
          The link may be incomplete, or it belongs to another organization.
        </EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        <ButtonLink variant="outline" render={<Link href={ADDRESS_START} />}>
          See your setups
        </ButtonLink>
      </EmptyContent>
    </Empty>
  );
}

export function OpenSetup({
  children,
  noun,
  setupId,
}: {
  children: (opened: OpenedSetup) => ReactNode;
  noun: string;
  setupId: string;
}) {
  const details = useSupportAddressDetails(setupId);
  const desk = useSupportAddressDesk();

  if (details.isMissing) {
    return <NotFound />;
  }

  return (
    <SettingsListState
      noun={noun}
      isLoading={details.isLoading || desk.isLoading}
      isError={details.isError || desk.isError}
      itemCount={details.data && desk.data ? 1 : 0}
      onRetry={async () =>
        await Promise.all([details.refetch(), desk.refetch()])
      }
    >
      {details.data?.allowed && desk.data?.allowed ? (
        children({ desk: desk.data, details: details.data })
      ) : (
        <AdministratorsOnly />
      )}
    </SettingsListState>
  );
}
