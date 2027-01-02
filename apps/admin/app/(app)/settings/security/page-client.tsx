"use client";

import { TenantLink as Link } from "@asym/auth/tenant-navigation";
import { useMC } from "@asym/lib/mission-control/context";
import { PageShell } from "@asym/ui/components/primitives/page-shell";
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@asym/ui/components/shadcn/alert";
import { Button, ButtonLink } from "@asym/ui/components/shadcn/button";
import { useEffect, useEffectEvent, useId, useRef } from "react";

import { runDetached } from "../../_lib/route-guards";

import {
  ACCESS_SECTIONS,
  AccessQueueSection,
} from "@/features/mission-control/workers/access-queue";
import { SensitiveReads } from "@/features/mission-control/workers/sensitive-reads";
import { useIdentityAccess } from "@/features/mission-control/workers/use-identity-access";

function ClearanceNeeded() {
  return (
    <Alert role="note">
      <AlertTitle>You need Security Clearance</AlertTitle>
      <AlertDescription>
        <p>
          Managing members or being an administrator doesn’t give you this queue
          by itself. Someone who manages members can give clearance to a staff
          role in Members.
        </p>
        <div className="pt-2">
          <ButtonLink
            variant="outline"
            render={<Link href="/settings/teams" />}
          >
            Open Members
          </ButtonLink>
        </div>
      </AlertDescription>
    </Alert>
  );
}

function ReadHistory() {
  const id = useId();

  return (
    <section aria-labelledby={id} className="flex flex-col gap-3 text-sm">
      <h2 id={id} className="text-lg font-semibold">
        Read history
      </h2>
      <p className="text-muted-foreground">
        Every time someone opened a protected identity, newest first. What they
        saw is never shown here.
      </p>
      <SensitiveReads grantId={null} />
    </section>
  );
}

export default function SecurityPage() {
  const { canManageMembers } = useMC();
  const id = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const { current, failure, notice, pending, run } = useIdentityAccess(null);
  const queue = current?.clearance ? current.queue : null;

  const load = useEffectEvent(() => runDetached(run()));

  useEffect(() => load(), []);

  const change = async (send: () => Promise<void>, message: string) => {
    await run(send, message);
    heading.current?.focus();
  };

  return (
    <PageShell
      title="Security"
      description="Who asked for, holds or used access to protected workers’ identities."
      density="compact"
    >
      <div data-sentry-block className="flex max-w-3xl flex-col gap-8">
        <section aria-labelledby={id} className="flex flex-col gap-4 text-sm">
          <h2
            id={id}
            ref={heading}
            tabIndex={-1}
            className="rounded-sm text-lg font-semibold focus-visible:outline-2 focus-visible:outline-ring"
          >
            Access queue
          </h2>
          <p role="status">{pending ? "Checking access…" : notice}</p>
          {failure ? (
            <p role="alert" className="text-destructive">
              {failure}
            </p>
          ) : null}
          {current && !queue ? <ClearanceNeeded /> : null}
          {queue
            ? ACCESS_SECTIONS.map((section) => (
                <AccessQueueSection
                  key={section}
                  section={section}
                  entries={queue[section]}
                  total={queue.counts[section]}
                  namesWorkers
                  pending={pending}
                  change={(send, message) => runDetached(change(send, message))}
                />
              ))
            : null}
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              variant="outline"
              disabled={pending}
              onClick={() => runDetached(run())}
            >
              Refresh queue
            </Button>
            {queue && canManageMembers ? (
              <ButtonLink
                variant="outline"
                render={<Link href="/settings/teams" />}
              >
                Manage who has clearance
              </ButtonLink>
            ) : null}
          </div>
        </section>
        {queue ? <ReadHistory /> : null}
      </div>
    </PageShell>
  );
}
