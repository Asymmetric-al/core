import { safeNextParam } from "@asym/auth/demo-login";
import { readServerAccountTenantState } from "@asym/auth/tenant-server";
import { AccountAddressScreen } from "@asym/ui/components/auth/AccountAddressScreen";
import { AuthScreenSkeleton } from "@asym/ui/components/auth/AuthScreenSkeleton";
import { redirect } from "next/navigation";
import { Suspense } from "react";

import { RequestHostMetadata } from "../../../request-host-metadata";

import type { Metadata } from "next";

import { hrefWithNext } from "@/lib/auth/next-href";
import { hostLeafMetadata } from "@/lib/core-metadata";

export async function generateMetadata(): Promise<Metadata> {
  return await hostLeafMetadata({
    title: "Find your donor account",
    description: "Get the address of your donor account by email.",
  });
}

type AccountAddressPageProps = {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

async function AccountAddressRequest({
  searchParams,
}: AccountAddressPageProps) {
  if ((await readServerAccountTenantState()).kind === "valid") {
    const { next } = await searchParams;

    redirect(
      hrefWithNext(
        "/login",
        safeNextParam((Array.isArray(next) ? next[0] : next) ?? null),
      ),
    );
  }

  return <AccountAddressScreen />;
}

export default function AccountAddressPage({
  searchParams,
}: AccountAddressPageProps) {
  return (
    <>
      <RequestHostMetadata />
      <Suspense
        fallback={<AuthScreenSkeleton label="Loading account search" />}
      >
        <AccountAddressRequest searchParams={searchParams} />
      </Suspense>
    </>
  );
}
