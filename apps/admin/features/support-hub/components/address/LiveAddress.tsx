"use client";

import type { SupportAddressSetup } from "@asym/api/admin/support-hub/address-setup-answers";
import { TenantLink as Link } from "@asym/auth/tenant-navigation";
import { CopyField } from "@asym/ui/components/primitives/copy-field";
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@asym/ui/components/shadcn/alert";
import { Badge } from "@asym/ui/components/shadcn/badge";
import { ButtonLink } from "@asym/ui/components/shadcn/button";
import { Card, CardContent, CardHeader } from "@asym/ui/components/shadcn/card";

import { useSpokenChange } from "../../hooks/use-spoken-change";
import { useSupportAddressReview } from "../../hooks/use-support-address";
import type { OpenAddressDesk } from "../../lib/address-draft";
import { inboxHref, setupHref } from "../../lib/address-links";
import { impactWords, obstacleWords } from "../../lib/address-obstacles";
import type { OpenReview } from "../../lib/address-review";
import { domainOf } from "../../lib/address-steps";
import { heldWords, waitingWords } from "../../lib/older-mail";
import { SettingsListState } from "../settings/SettingsListState";
import { AdministratorsOnly } from "./AdministratorsOnly";
import { StageHeading } from "./StageHeading";

const NOTHING_ELSE =
  "Nothing else changes by itself. Your website, letters and receipts keep the address they show now.";

function outsideWords({
  path,
  publicAddress,
  receivingAddress,
}: SupportAddressSetup) {
  if (publicAddress === null) {
    return [];
  }

  if (path === "new") {
    return [`Leave the DNS records of ${domainOf(publicAddress)} as they are.`];
  }

  return receivingAddress === publicAddress
    ? []
    : [
        `Leave the forwarding from ${publicAddress} to ${receivingAddress} on.`,
        "Answer people in Asym. What somebody answers from the mailbox itself doesn’t show up here.",
        "The mailbox keeps its own copies by its own rules. Its older mail isn’t copied to Asym.",
      ];
}

const NONE_HELD = "No held mail is left from the time of the setup.";

function MailState({
  review,
  settings,
}: {
  review: OpenReview;
  settings: string;
}) {
  const { olderMail, setup, unmet, waiting } = review;
  const moving = waiting.count === 0 ? NONE_HELD : heldWords(waiting.count);
  const problem = unmet.at(0);
  useSpokenChange(moving);

  return (
    <>
      {problem ? (
        <Alert variant="warning" role="note">
          <AlertTitle>{obstacleWords(problem, setup).title}</AlertTitle>
          <AlertDescription>
            <p>{impactWords(problem)}</p>
            <ButtonLink
              variant="outline"
              size="sm"
              render={<Link href={settings} />}
            >
              See what to do
            </ButtonLink>
          </AlertDescription>
        </Alert>
      ) : null}
      <p>{moving}</p>
      {olderMail.count === 0 ? null : (
        <div className="flex flex-col items-start gap-2">
          <p>{`${waitingWords(olderMail)}.`}</p>
          <ButtonLink
            variant="outline"
            size="sm"
            render={<Link href={settings} />}
          >
            Decide about older mail
          </ButtonLink>
        </div>
      )}
    </>
  );
}

export function LiveAddress({
  arrives,
  desk,
  setup,
}: {
  arrives: boolean;
  desk: OpenAddressDesk;
  setup: SupportAddressSetup;
}) {
  const address = setup.publicAddress ?? "";
  const settings = setupHref(setup.id, "settings");
  const inbox = desk.inboxes.find(({ id }) => id === setup.inboxId);
  const review = useSupportAddressReview(setup.id);

  if (review.data?.allowed === false) {
    return <AdministratorsOnly />;
  }

  return (
    <Card className="min-w-0">
      <CardHeader>
        <Badge variant="success">Active</Badge>
        <StageHeading arrives={arrives}>{`${address} is live`}</StageHeading>
      </CardHeader>
      <CardContent>
        <div className="flex max-w-2xl min-w-0 flex-col gap-5 text-sm leading-relaxed wrap-anywhere">
          <CopyField label="People write to" value={address} />
          {inbox ? (
            <>
              <p>{`New mail to this address comes to the ${inbox.name} inbox.`}</p>
              <div className="flex flex-wrap gap-2">
                <ButtonLink render={<Link href={inboxHref(inbox.id)} />}>
                  Open inbox
                </ButtonLink>
                <ButtonLink variant="outline" render={<Link href={settings} />}>
                  Email settings
                </ButtonLink>
              </div>
            </>
          ) : null}
          <SettingsListState
            noun="the waiting mail"
            isLoading={review.isLoading}
            isError={review.isError}
            itemCount={review.isError || review.data === undefined ? 0 : 1}
            onRetry={review.refetch}
          >
            {review.data?.allowed ? (
              <MailState review={review.data} settings={settings} />
            ) : null}
          </SettingsListState>
          <div className="flex flex-col gap-2">
            <h3 className="font-semibold">Good to know</h3>
            <ul className="flex list-disc flex-col gap-1 pl-5">
              {[...outsideWords(setup), NOTHING_ELSE].map((words) => (
                <li key={words}>{words}</li>
              ))}
            </ul>
          </div>
        </div>
      </CardContent>
    </Card>
  );
}
