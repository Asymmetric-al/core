"use client";

import { TenantLink as Link } from "@asym/auth/tenant-navigation";
import { PageShell } from "@asym/ui/components/primitives/page-shell";
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@asym/ui/components/shadcn/alert";
import { ButtonLink } from "@asym/ui/components/shadcn/button";

export function isCareAccessDeniedError(
  error: unknown,
): error is { status: 403 } {
  return (
    typeof error === "object" &&
    error !== null &&
    "status" in error &&
    error.status === 403
  );
}

export function CareNoAccessState({ title }: { title: string }) {
  return (
    <PageShell title={title} density="compact">
      <Alert role="note">
        <AlertTitle>No access to Member Care</AlertTitle>
        <AlertDescription>
          <div className="pt-2">
            <ButtonLink variant="outline" render={<Link href="/" />}>
              Go to home
            </ButtonLink>
          </div>
        </AlertDescription>
      </Alert>
    </PageShell>
  );
}
