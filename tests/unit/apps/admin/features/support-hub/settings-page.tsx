import { fireEvent, screen } from "@testing-library/react";

import { EmailSettings } from "../../../../../../apps/admin/features/support-hub/components/address/EmailSettings";
import type { RouteBody } from "../../../../../../apps/admin/features/mission-control/route-answer";
import { details, live, proved, review, SETUP_ID } from "./address-fixture";
import type { OpenDetails, OpenReview } from "./address-fixture";
import { answers } from "./address-page";
import { openSetupPage, REVIEW } from "./setup-page";

export const FINE = "Asym knows of no problem with this address right now.";

export const inUse = (change: Partial<OpenDetails> = {}) =>
  details({
    setup: live(),
    obstacle: null,
    goesTo: { inboxId: "care", byDomainRule: false },
    mailbox: proved(),
    route: proved(),
    ...change,
  });

export function openSettings(
  found: Partial<OpenReview> = {},
  {
    reads = {},
    stored = inUse(),
    ...options
  }: Parameters<typeof openSetupPage>[1] & { stored?: RouteBody } = {},
) {
  return openSetupPage(stored, {
    page: <EmailSettings setupId={SETUP_ID} />,
    reads: { [REVIEW]: answers(review({ setup: live(), ...found })), ...reads },
    ...options,
  });
}

export const panel = async (name: string) =>
  await screen.findByRole("region", { name });

export function press(name: string) {
  const button = screen.getByRole("button", { name });
  button.focus();
  fireEvent.click(button);
}
