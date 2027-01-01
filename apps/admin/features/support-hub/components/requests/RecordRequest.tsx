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
import { Phone } from "lucide-react";
import * as React from "react";

import { useSupportAgents } from "../../hooks/use-support-agents";
import { useSupportInboxCover } from "../../hooks/use-support-inbox-settings";
import { SUPPORT_AGENT_SETUP_MESSAGE } from "../../lib/agent-setup";
import { useCurrentSupportAgentId } from "../../lib/current-agent";
import { SettingsListState } from "../settings/SettingsListState";
import { RecordRequestForm } from "./RecordRequestForm";

import type { ReactElement } from "react";

const toInbox = <Link href="/support">Back to the inbox</Link>;

function NotNow({
  title,
  description,
  link = toInbox,
}: {
  title: string;
  description: string;
  link?: ReactElement;
}) {
  return (
    <Empty role="status" className="py-16">
      <EmptyHeader>
        <EmptyTitle>
          <h2>{title}</h2>
        </EmptyTitle>
        <EmptyDescription>{description}</EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        <ButtonLink variant="outline" size="sm" render={link} />
      </EmptyContent>
    </Empty>
  );
}

export function RecordRequestAction() {
  const agentId = useCurrentSupportAgentId();
  const { data: cover } = useSupportInboxCover();

  return agentId && cover?.takesRequests ? (
    <ButtonLink
      variant="outline"
      size="sm"
      render={<Link href="/support/requests/new" prefetch={false} />}
    >
      <Phone aria-hidden="true" />
      Record a request
    </ButtonLink>
  ) : null;
}

export function RecordRequest() {
  const agents = useSupportAgents();
  const agentId = useCurrentSupportAgentId();
  const cover = useSupportInboxCover({ refresh: true });
  const [isOpen, setIsOpen] = React.useState(false);

  if (isOpen) {
    return <RecordRequestForm cover={cover} />;
  }

  if (!cover.data || !agents.isReady) {
    return (
      <SettingsListState
        noun="the inboxes"
        isLoading={cover.isLoading || agents.isLoading}
        isError={cover.isError || agents.isError}
        itemCount={0}
        onRetry={async () => {
          const [read] = await Promise.all([cover.refetch(), agents.refetch()]);

          return read;
        }}
      >
        {null}
      </SettingsListState>
    );
  }

  const { inboxes, staff, takesRequests } = cover.data;

  if (!takesRequests) {
    return (
      <NotNow
        title="Support Hub can’t record requests yet"
        description="It isn’t turned on."
      />
    );
  }

  if (!agentId) {
    return (
      <NotNow
        title="Only a support agent can record a request"
        description={
          staff
            ? "You’re not one yet. You can turn that on yourself."
            : SUPPORT_AGENT_SETUP_MESSAGE
        }
        link={
          staff ? (
            <Link href="/support/settings/collaborators">
              Choose who can answer
            </Link>
          ) : undefined
        }
      />
    );
  }

  if (inboxes.length === 0) {
    return (
      <NotNow
        title="There is no inbox yet"
        description={
          staff
            ? "A request needs an inbox, so somebody looks after it."
            : "A request needs an inbox, so somebody looks after it. Ask an administrator to add one."
        }
        link={
          staff ? (
            <Link href="/support/settings/inbox">Add an inbox</Link>
          ) : undefined
        }
      />
    );
  }

  if (inboxes.every(({ people }) => people.length === 0)) {
    return (
      <NotNow
        title="Nobody covers an inbox yet"
        description={
          staff
            ? "A request needs somebody who looks after it."
            : "A request needs somebody who looks after it. Ask an administrator to choose who covers an inbox."
        }
        link={
          staff ? (
            <Link href="/support/settings/inbox">Choose who covers it</Link>
          ) : undefined
        }
      />
    );
  }

  setIsOpen(true);

  return null;
}
