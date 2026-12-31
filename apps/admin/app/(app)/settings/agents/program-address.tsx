"use client";

import type { ProgramAddress as Address } from "@asym/api/admin/agents/answers";
import { TenantLink as Link } from "@asym/auth/tenant-navigation";
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@asym/ui/components/shadcn/alert";
import { Button, ButtonLink } from "@asym/ui/components/shadcn/button";
import { useState } from "react";

import { runDetached } from "../../_lib/route-guards";

type Copying = "ready" | "copied" | "failed";

function AddressToCopy({ address }: { address: string }) {
  const [copying, setCopying] = useState<Copying>("ready");

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(address);
      setCopying("copied");
    } catch {
      setCopying("failed");
    }
  };

  return (
    <>
      <div className="flex flex-wrap items-center gap-3">
        <code dir="ltr" className="font-mono text-sm wrap-anywhere">
          {address}
        </code>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => runDetached(copy())}
        >
          {copying === "copied" ? "Copied" : "Copy address"}
        </Button>
      </div>
      <p role="status" className="text-sm text-muted-foreground empty:hidden">
        {copying === "failed"
          ? "Select the address and copy it yourself."
          : null}
      </p>
    </>
  );
}

export function ProgramAddress({ program }: { program: Address }) {
  if (program.state === "unread") {
    return (
      <Alert role="note">
        <AlertTitle>Core couldn’t read your website’s address</AlertTitle>
        <AlertDescription>
          Programs need it to connect. Reload the page to try again.
        </AlertDescription>
      </Alert>
    );
  }

  if (program.state === "none") {
    return (
      <Alert role="note">
        <AlertTitle>Programs need your own website address</AlertTitle>
        <AlertDescription>
          <p>
            A program connects at the address of your organization’s website,
            and that isn’t live in Core yet.
          </p>
          <div className="pt-2">
            <ButtonLink
              variant="outline"
              render={<Link href="/settings/sites" />}
            >
              Go to Sites
            </ButtonLink>
          </div>
        </AlertDescription>
      </Alert>
    );
  }

  return (
    <section
      className="flex flex-col gap-2"
      aria-labelledby="agents-program-address"
    >
      <h2 id="agents-program-address" className="text-base font-medium">
        Address for your programs
      </h2>
      <p className="text-sm text-muted-foreground">
        Enter it in the program you want to connect. The program then opens Core
        and asks you to allow it.
      </p>
      <AddressToCopy key={program.address} address={program.address} />
    </section>
  );
}
