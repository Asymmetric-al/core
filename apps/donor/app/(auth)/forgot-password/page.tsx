import { safeNextParam } from "@asym/auth/demo-login";
import { readServerAccountTenantState } from "@asym/auth/tenant-server";
import { AuthScreenSkeleton } from "@asym/ui/components/auth/AuthScreenSkeleton";
import { ForgotPasswordScreen } from "@asym/ui/components/auth/ForgotPasswordScreen";
import { redirect } from "next/navigation";
import { Suspense } from "react";

import { RequestHostMetadata } from "../../request-host-metadata";

import type { Metadata } from "next";

import { hrefWithNext } from "@/lib/auth/next-href";
import { hostLeafMetadata } from "@/lib/core-metadata";

export async function generateMetadata(): Promise<Metadata> {
  return await hostLeafMetadata({
    title: "Reset your password",
    description: "Reset your donor portal password by email.",
  });
}

type ForgotPasswordPageProps = {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

async function PasswordMailRequest({ searchParams }: ForgotPasswordPageProps) {
  if ((await readServerAccountTenantState()).kind === "valid") {
    const { next } = await searchParams;

    redirect(
      hrefWithNext(
        "/login",
        safeNextParam((Array.isArray(next) ? next[0] : next) ?? null),
      ),
    );
  }

  return (
    <ForgotPasswordScreen subtitle="Enter the email address you sign in with, usually the one your gift receipts go to. We’ll email you a link to choose a new password." />
  );
}

export default function ForgotPasswordPage({
  searchParams,
}: ForgotPasswordPageProps) {
  return (
    <>
      <RequestHostMetadata />
      <Suspense
        fallback={<AuthScreenSkeleton label="Loading password reset" />}
      >
        <PasswordMailRequest searchParams={searchParams} />
      </Suspense>
    </>
  );
}
