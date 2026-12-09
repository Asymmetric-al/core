import { NextResponse } from "next/server";
import { z } from "zod";

import { parseSupportTicketListParams } from "./query";
import { createSupportTicket, listSupportTickets } from "./service";
import { ensureJsonBody } from "../../shared/http-errors";
import { withOperation } from "../../shared/with-operation";

import type { SupportTicketCreatedAnswer } from "./ticket-answers";

const createSupportTicketSchema = z.object({
  contactId: z.string().uuid().optional(),
  contactEmail: z.string().email().optional().or(z.literal("")),
  contactName: z.string().trim().min(1, "Contact is required."),
  priority: z.enum(["low", "normal", "high", "urgent"]),
  queueId: z.enum(["donor_care", "mobilization", "missionary_support"]),
  subject: z.string().trim().min(1, "Subject is required."),
  summary: z.string().trim().min(1, "Summary is required."),
});

export const GET = withOperation(
  async ({ auth, request, sessionClient }) => {
    const searchParams = new URL(request.url).searchParams;
    const params = parseSupportTicketListParams(searchParams);

    return NextResponse.json(
      await listSupportTickets(sessionClient, auth.tenantId, params),
    );
  },
  { capability: "admin.dashboard.access" },
);

export const POST = withOperation(
  async ({ auth, request, sessionClient }) => {
    const body = await ensureJsonBody(request);
    const parsed = createSupportTicketSchema.safeParse(body);

    if (!parsed.success) {
      return NextResponse.json(
        {
          error: "Invalid support ticket payload.",
          details: parsed.error.flatten(),
        },
        { status: 422 },
      );
    }

    const ticket = await createSupportTicket(
      sessionClient,
      auth.tenantId,
      auth.userId,
      {
        ...parsed.data,
        contactId: parsed.data.contactId || undefined,
        contactEmail: parsed.data.contactEmail || undefined,
      },
    );

    return NextResponse.json(ticket satisfies SupportTicketCreatedAnswer, {
      status: 201,
    });
  },
  { capability: "admin.dashboard.access" },
);
