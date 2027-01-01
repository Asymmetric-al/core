import { fireEvent, screen } from "@testing-library/react";
import type { ReactElement, ReactNode } from "react";

import { AddressSetup } from "../../../../../../apps/admin/features/support-hub/components/address/AddressSetup";
import { ConfirmProvider } from "../../../../../../apps/admin/features/support-hub/components/workspace/confirm-provider";
import { SupportNowProvider } from "../../../../../../apps/admin/features/support-hub/lib/now";
import type { RouteBody } from "../../../../../../apps/admin/features/mission-control/route-answer";
import {
  cover,
  desk,
  destinations,
  details,
  review,
  SETUP_ID,
} from "./address-fixture";
import { answers, openAddressPage } from "./address-page";
import type { Answer } from "./address-page";

export const DESK = "/api/admin/support/address-setups";
export const DETAILS = `${DESK}/${SETUP_ID}`;
export const REVIEW = `${DETAILS}/review`;
export const CONFIRMATION = `${DETAILS}/confirmation`;
export const REPLIES = "/api/email/reply-destinations";
export const DESTINATIONS = `${REPLIES}?setupId=${SETUP_ID}`;
export const COVER = "/api/admin/support/inboxes/cover";

export const SetupPlace = ({ children }: { children: ReactNode }) => (
  <SupportNowProvider>
    <ConfirmProvider>{children}</ConfirmProvider>
  </SupportNowProvider>
);

export function openSetupPage(
  stored: RouteBody = details(),
  {
    known = desk(),
    page = <AddressSetup setupId={SETUP_ID} />,
    reads = {},
    search,
    writes,
  }: {
    known?: RouteBody;
    page?: ReactElement;
    reads?: Record<string, Answer>;
    search?: string;
    writes?: Answer[];
  } = {},
) {
  return openAddressPage(<SetupPlace>{page}</SetupPlace>, {
    reads: {
      [DESK]: answers(known),
      [DETAILS]: answers(stored),
      [DESTINATIONS]: answers(destinations()),
      [REVIEW]: answers(review()),
      [CONFIRMATION]: answers({ allowed: true, confirmation: null }),
      [COVER]: answers(cover()),
      ...reads,
    },
    search,
    writes,
  });
}

export async function choosePerson(name: RegExp) {
  fireEvent.click(
    await screen.findByRole("combobox", {
      name: "Who reads what arrives here?",
    }),
  );

  const option = await screen.findByRole("option", { name });
  fireEvent.mouseMove(option);
  fireEvent.click(option);
}
