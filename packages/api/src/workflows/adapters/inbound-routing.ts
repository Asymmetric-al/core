import type { getAdminClient } from "@asym/database/supabase/admin";
import { z } from "zod";

import { extractEmailAddress } from "../../email/address";
import type { RequestSessionClient } from "../../shared/request-session-client";

import type { InboundEmailRow } from "./inbound-email";

type RoutingClient = NonNullable<ReturnType<typeof getAdminClient>["client"]>;

type InboundRouteReadClient =
  | Pick<RoutingClient, "from">
  | Pick<RequestSessionClient, "from">;

type InboundRouteScope = "recipient" | "alias" | "domain_default";

interface SupportInboundRoute {
  id: string;
  tenant_id: string;
  scope: InboundRouteScope;
  match_value: string;
  inbox_id: string;
  is_active: boolean;
}

export type InboundRouteDecision =
  | { kind: "inbox"; inboxId: string; source: string }
  | {
      kind: "review";
      reason: "no_route" | "ambiguous";
      candidateInboxIds: string[];
    };

const supportInboundRouteSchema = z.object({
  id: z.string(),
  tenant_id: z.string(),
  scope: z.enum(["recipient", "alias", "domain_default"]),
  match_value: z.string(),
  inbox_id: z.string(),
  is_active: z.boolean(),
});

function onlyEntry(entries: Set<string>): string | null {
  if (entries.size !== 1) {
    return null;
  }

  return entries.values().next().value ?? null;
}

function recipientAddresses(row: InboundEmailRow): string[] {
  return [
    ...new Set(
      [
        ...row.to_recipients,
        ...row.cc_recipients,
        ...row.bcc_recipients,
      ].flatMap((value) => {
        const address = extractEmailAddress(value);

        return address ? [address] : [];
      }),
    ),
  ];
}

function recipientDomains(recipients: string[]): string[] {
  return [
    ...new Set(
      recipients.flatMap((address) => {
        const domain = address.split("@")[1];

        return domain ? [domain] : [];
      }),
    ),
  ];
}

function threadLookupError({ message }: { message: string }) {
  return new Error(`inbound_route_thread_lookup_failed: ${message}`);
}

async function readParentInbox(client: RoutingClient, row: InboundEmailRow) {
  if (!row.in_reply_to_header) {
    return null;
  }

  const { data: threadParent, error: parentError } = await client
    .from("email_inbound_messages")
    .select("conversation_id")
    .eq("tenant_id", row.tenant_id)
    .eq("message_id_header", row.in_reply_to_header)
    .not("conversation_id", "is", null)
    .limit(1)
    .maybeSingle();

  if (parentError) {
    throw threadLookupError(parentError);
  }

  const conversationId = threadParent?.conversation_id ?? null;

  if (!conversationId) {
    return null;
  }

  const { data: conversation, error: conversationError } = await client
    .from("support_conversations")
    .select("inbox_id")
    .eq("tenant_id", row.tenant_id)
    .eq("id", conversationId)
    .maybeSingle();

  if (conversationError) {
    throw threadLookupError(conversationError);
  }

  return conversation?.inbox_id ?? null;
}

const FUNCTION_NOT_FOUND = "PGRST202";

async function readAnsweredInbox(client: RoutingClient, row: InboundEmailRow) {
  if (!row.in_reply_to_header && row.references_headers.length === 0) {
    return null;
  }

  const { data, error } = await client.rpc("inbound_email_answered_inbox", {
    p_expected_tenant_id: row.tenant_id,
    p_inbound_email_id: row.id,
  });

  if (error?.code === FUNCTION_NOT_FOUND) {
    return await readParentInbox(client, row);
  }

  if (error) {
    throw threadLookupError(error);
  }

  return z.string().nullable().parse(data);
}

/**
 * Resolve the route for a tenant-owned inbound email. Known routes —
 * thread replies into existing conversations, configured Support Hub inbox
 * addresses, saved recipient/alias routes, and explicitly approved
 * tenant-domain defaults — route automatically. New sender, unusual subject,
 * or attachments alone never force review: the decision uses recipients and
 * threading only. Unknown or ambiguous safe routes hold for tenant review.
 */
export async function resolveInboundRouteDecision(
  client: RoutingClient,
  row: InboundEmailRow,
): Promise<InboundRouteDecision> {
  // 1. Thread reply into an existing conversation: route to that inbox.
  const answeredInbox = await readAnsweredInbox(client, row);

  if (answeredInbox !== null) {
    return { kind: "inbox", inboxId: answeredInbox, source: "thread_reply" };
  }

  const recipients = recipientAddresses(row);

  // 2. Configured Support Hub inbox addresses.
  const { data: inboxes, error: inboxError } = await client
    .from("support_inboxes")
    .select("id, inbound_address")
    .eq("tenant_id", row.tenant_id);

  if (inboxError) {
    throw new Error(`inbound_route_inbox_lookup_failed: ${inboxError.message}`);
  }

  const inboxMatches = new Set<string>();

  for (const inbox of inboxes ?? []) {
    const address = (inbox.inbound_address ?? "").toLowerCase();

    if (address && recipients.includes(address)) {
      inboxMatches.add(inbox.id);
    }
  }

  const singleInbox = onlyEntry(inboxMatches);

  if (singleInbox !== null) {
    return {
      kind: "inbox",
      inboxId: singleInbox,
      source: "inbox_address",
    };
  }

  if (inboxMatches.size > 1) {
    return {
      kind: "review",
      reason: "ambiguous",
      candidateInboxIds: [...inboxMatches].sort(),
    };
  }

  // 3. Saved tenant routes: exact recipient/alias first, then approved
  //    tenant-domain defaults.
  const { data: routes, error: routesError } = await client
    .from("support_inbound_routes")
    .select("id, tenant_id, scope, match_value, inbox_id, is_active")
    .eq("tenant_id", row.tenant_id)
    .eq("is_active", true);

  if (routesError) {
    throw new Error(`inbound_route_lookup_failed: ${routesError.message}`);
  }

  const savedRoutes = z.array(supportInboundRouteSchema).parse(routes ?? []);
  const domains = recipientDomains(recipients);

  const exactMatches = new Set<string>();

  for (const route of savedRoutes) {
    if (
      (route.scope === "recipient" || route.scope === "alias") &&
      recipients.includes(route.match_value.toLowerCase())
    ) {
      exactMatches.add(route.inbox_id);
    }
  }

  const singleExactMatch = onlyEntry(exactMatches);

  if (singleExactMatch !== null) {
    return {
      kind: "inbox",
      inboxId: singleExactMatch,
      source: "saved_route",
    };
  }

  if (exactMatches.size > 1) {
    return {
      kind: "review",
      reason: "ambiguous",
      candidateInboxIds: [...exactMatches].sort(),
    };
  }

  const domainMatches = new Set<string>();

  for (const route of savedRoutes) {
    if (
      route.scope === "domain_default" &&
      domains.includes(route.match_value.toLowerCase())
    ) {
      domainMatches.add(route.inbox_id);
    }
  }

  const singleDomainMatch = onlyEntry(domainMatches);

  if (singleDomainMatch !== null) {
    return {
      kind: "inbox",
      inboxId: singleDomainMatch,
      source: "domain_default",
    };
  }

  if (domainMatches.size > 1) {
    return {
      kind: "review",
      reason: "ambiguous",
      candidateInboxIds: [...domainMatches].sort(),
    };
  }

  return { kind: "review", reason: "no_route", candidateInboxIds: [] };
}

/**
 * Hold an inbound email for tenant routing review. Idempotent: replays reuse
 * the open review for the same inbound email.
 *
 * The pending-uniqueness guarantee comes from the PARTIAL unique index
 * idx_support_inbound_routing_reviews_pending (WHERE status = 'pending'),
 * which Postgres cannot use as an ON CONFLICT arbiter through PostgREST.
 * A plain insert with 23505 tolerance gives the same idempotency.
 */
export async function ensureRoutingReview(
  client: RoutingClient,
  row: InboundEmailRow,
  decision: Extract<InboundRouteDecision, { kind: "review" }>,
  dispatchRequestId?: string,
): Promise<"superseded" | undefined> {
  const args = {
    p_expected_tenant_id: row.tenant_id,
    p_inbound_email_id: row.id,
    p_reason: decision.reason,
    p_candidate_inbox_ids: decision.candidateInboxIds,
  };

  const { data, error } = dispatchRequestId
    ? await client.rpc("inbound_email_review_dispatch", {
        ...args,
        p_dispatch_request_id: dispatchRequestId,
      })
    : await client.rpc("inbound_email_ensure_routing_review", args);

  if (error && error.code !== "23505") {
    throw new Error(`inbound_routing_review_failed: ${error.message}`);
  }

  return z.object({ outcome: z.literal("superseded") }).safeParse(data).success
    ? "superseded"
    : undefined;
}

export async function listInboundRoutes(
  client: InboundRouteReadClient,
  tenantId: string,
): Promise<SupportInboundRoute[]> {
  const { data, error } = await client
    .from("support_inbound_routes")
    .select("id, tenant_id, scope, match_value, inbox_id, is_active")
    .eq("tenant_id", tenantId)
    .order("created_at", { ascending: false });

  if (error) {
    throw new Error(`inbound_route_list_failed: ${error.message}`);
  }

  return z.array(supportInboundRouteSchema).parse(data ?? []);
}
