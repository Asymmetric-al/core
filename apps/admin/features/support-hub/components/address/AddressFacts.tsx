"use client";

import { TenantLink as Link } from "@asym/auth/tenant-navigation";
import { ButtonLink } from "@asym/ui/components/shadcn/button";

import type { AddressInbox } from "../../lib/address-draft";
import { EMAIL_DELIVERY, INBOX_SETTINGS } from "../../lib/address-links";
import type { OpenReview } from "../../lib/address-review";
import { NO_NAME } from "../settings/inbox/PeopleChoice";

interface Fact {
  readonly name: string;
  readonly value: string;
  readonly change?: { readonly href: string; readonly label: string };
}

function whatPeopleSee({ sender, setup }: OpenReview): Fact[] {
  const address = setup.publicAddress ?? "";

  return [
    { name: "People write to", value: address },
    {
      name: "Replies come from",
      value: sender ? `${sender.name} <${sender.email}>` : "No sender yet",
      change: { href: EMAIL_DELIVERY, label: "Change the sender" },
    },
    { name: "Their reply returns to", value: address },
    {
      name: "Signature",
      value:
        "The name, title and email address of whoever answers. They can leave it out.",
    },
  ];
}

const whoHandlesIt = ({ cover }: OpenReview, inbox: string): Fact[] => [
  { name: "Inbox", value: inbox },
  {
    name: "Covered by",
    value: cover.map(({ name }) => name ?? NO_NAME).join(", ") || "Nobody yet",
    change: { href: INBOX_SETTINGS, label: "Change who covers it" },
  },
  { name: "Who can read it", value: "Everyone on staff." },
  { name: "New conversations", value: "Nobody is assigned automatically." },
  {
    name: "Automatic confirmation",
    value: "Off. People who write get no automatic answer.",
  },
];

function Facts({ facts, title }: { facts: readonly Fact[]; title: string }) {
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <h3 className="font-semibold">{title}</h3>
      <dl className="flex flex-col gap-3 text-sm leading-relaxed">
        {facts.map(({ change, name, value }) => (
          <div key={name} className="grid gap-x-4 sm:grid-cols-3">
            <dt className="text-muted-foreground">{name}</dt>
            <dd className="sm:col-span-2">
              <p className="font-medium">{value}</p>
              {change ? (
                <ButtonLink
                  variant="link"
                  size="xs"
                  className="-ml-2"
                  render={<Link href={change.href} />}
                >
                  {change.label}
                </ButtonLink>
              ) : null}
            </dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

export function AddressFacts({
  inboxes,
  review,
}: {
  inboxes: readonly AddressInbox[];
  review: OpenReview;
}) {
  const inbox = inboxes.find(({ id }) => id === review.setup.inboxId);

  return (
    <>
      <Facts title="What people see" facts={whatPeopleSee(review)} />
      <Facts
        title="Who handles it"
        facts={whoHandlesIt(review, inbox?.name ?? "The chosen inbox")}
      />
    </>
  );
}
