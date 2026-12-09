import { NextResponse } from "next/server";

import { getSupportTicket } from "./service";
import { withOperation } from "../../shared/with-operation";

interface SupportTicketRouteParams {
  params: Promise<{ id: string }>;
}

export const GET = withOperation<SupportTicketRouteParams>(
  async ({ auth, sessionClient }, routeContext) => {
    const { id } = await (routeContext as SupportTicketRouteParams).params;
    const ticket = await getSupportTicket(sessionClient, auth.tenantId, id);

    if (!ticket) {
      return NextResponse.json(
        { error: "Support ticket not found." },
        { status: 404 },
      );
    }

    return NextResponse.json(ticket);
  },
  { capability: "admin.dashboard.access" },
);
