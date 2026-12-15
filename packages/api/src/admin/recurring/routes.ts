import { NextResponse } from "next/server";

import type { RecurringDispatchPort } from "../../donate/recurring-contract";

const notBuilt = async () =>
  NextResponse.json({ error: "Not built yet." }, { status: 501 });

export function recurringRoutes(
  _deps: { dispatch?: RecurringDispatchPort } = {},
) {
  return { listGET: notBuilt, cancelPOST: notBuilt, adoptPOST: notBuilt };
}

export const {
  listGET: recurringCommitmentsGET,
  cancelPOST: recurringCancelPOST,
  adoptPOST: recurringCaseAdoptPOST,
} = recurringRoutes();
