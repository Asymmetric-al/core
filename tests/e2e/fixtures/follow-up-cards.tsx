import * as React from "react";
import { createRoot } from "react-dom/client";

import { FollowUpsGrid } from "../../../apps/admin/app/(app)/tasks/follow-ups-grid";

import type { MissionControlNeedsAttentionItem } from "@asym/database/hooks";

const root = document.querySelector("#root");

if (!root) {
  throw new Error("Missing #root mount element.");
}

const gift = "80000000-0000-4000-8000-000000000001";

function followUp(
  id: string,
  summary: string,
): MissionControlNeedsAttentionItem {
  return {
    id,
    taskId: id,
    issueType: "recurring_request_unconfirmed",
    issueLabel: "Monthly gift request",
    urgency: "critical",
    status: "open",
    summary,
    contributionId: null,
    donorId: null,
    destination: "monthly_gifts",
    answers: ["in_place", "not_in_place", "dismissed"],
    firstSeenAt: "2026-11-01T00:00:00Z",
    lastSeenAt: "2026-11-01T00:00:00Z",
  };
}

const items = [
  followUp(
    "one",
    `The payment provider has not confirmed a card change. Commitment ${gift}.`,
  ),
  followUp(
    "two",
    `The payment provider has not confirmed a card change. Commitment ${gift.replaceAll("-", "")}${gift.replaceAll("-", "")}.`,
  ),
];

function Cards() {
  const heading = React.useRef<HTMLHeadingElement>(null);

  return (
    <main className="p-4">
      <h1 ref={heading}>Tasks</h1>
      <FollowUpsGrid
        items={items}
        heading={heading}
        reload={async () => ({ isSuccess: true })}
        refreshError={null}
      />
    </main>
  );
}

createRoot(root).render(<Cards />);
