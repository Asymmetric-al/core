import { z } from "zod";
import {
  createFakeSupabaseClient,
  FAKE_SUPABASE_URL,
  postgrestRequestUrl,
} from "../../../../packages/api/tests/fixtures/fake-supabase-client";
import { NextRequest } from "next/server";
import type { serviceClient } from "./wp8b-3-p3-harness";
import { readInteger, readRow, readText } from "./postgres-result";
import { processResendWebhook } from "../../../../packages/api/src/email/webhooks/resend";
import { dispatchInboundMessage } from "../../../../packages/api/src/email/inbound-delivery";
import type { DispatchRecoveryScanDeps } from "../../../../packages/api/src/workflows/recovery";

type Dispatcher = NonNullable<DispatchRecoveryScanDeps["dispatcher"]>;

export const transportFailures: unknown[] = [];

export function inboundWebhook(
  mail: { email: string; recipient: string; event: string },
  dispatcher: Dispatcher,
) {
  const event = {
    type: "email.received",
    created_at: new Date().toISOString(),
    data: { email_id: mail.email, to: [mail.recipient] },
  };

  return processResendWebhook(
    new NextRequest("http://localhost/api/email/webhooks/resend", {
      method: "POST",
      headers: {
        "svix-id": mail.event,
        "svix-timestamp": "123",
        "svix-signature": "fixture",
      },
      body: "{}",
    }),
    ({ headers, payload }) => {
      if (
        headers["svix-id"] !== mail.event ||
        headers["svix-timestamp"] !== "123" ||
        headers["svix-signature"] !== "fixture" ||
        payload !== "{}"
      ) {
        const error = new Error("Unexpected inbound webhook headers or body");
        transportFailures.push(error);
        throw error;
      }

      return { success: true, event };
    },
    undefined,
    dispatcher,
  );
}

export const releaseUnavailable = new Error("release unavailable");

export function dispatchTransport(
  resolve: () => ReturnType<typeof serviceClient>,
  role: "service" | "session" = "service",
): typeof fetch {
  return async (input, init) => {
    try {
      const { origin, pathname, searchParams } = postgrestRequestUrl(input);

      if (origin !== FAKE_SUPABASE_URL) {
        throw new Error("Unexpected dispatch origin");
      }

      const client = resolve();

      if (pathname.startsWith("/rest/v1/rpc/")) {
        const name = /^\/rest\/v1\/rpc\/([a-z_]+)$/.exec(pathname)?.[1];

        if (
          init?.method !== "POST" ||
          searchParams.size !== 0 ||
          !name ||
          !(role === "session"
            ? name === "upsert_tenant_email_settings"
            : [
                "acquire_workflow_work_claim",
                "release_workflow_work_claim",
                "record_workflow_dispatch_outcome",
                "mail_inbound_store",
                "mail_delivery_apply_event",
                "mail_receiving_read_key",
                "mark_tenant_email_settings_inbound_proven",
                "inbound_email_dispatch_state",
                "inbound_email_record_dispatch_body",
                "inbound_email_record_dispatch_reply_body",
                "inbound_email_review_dispatch",
                "inbound_email_route_dispatch",
                "inbound_email_ensure_routing_review",
                "inbound_email_record_body",
                "inbound_email_record_reply_to",
                "inbound_email_record_routing_failure",
                "inbound_email_record_attachments",
                "inbound_email_release_dispatch",
                "inbound_email_answered_inbox",
                "inbound_email_route_to_support_hub",
                "inbound_email_link_support_message",
                "record_tenant_email_provider_facts",
              ].includes(name))
        ) {
          throw new Error(`Unexpected RPC request ${pathname}`);
        }

        const params = readRow(await new Response(init.body).json());
        const { data, error } = await client.rpc(name, params);

        if (error) {
          transportFailures.push(error);

          return Response.json(error, { status: 400 });
        }

        return Response.json(data);
      }

      const table = /^\/rest\/v1\/([a-z_]+)$/.exec(pathname)?.[1];

      if (
        role !== "service" ||
        !table ||
        ![
          "workflow_dispatch_requests",
          "email_inbound_messages",
          "tenants",
          "tenant_email_settings",
          "support_conversations",
          "support_messages",
          "support_inboxes",
          "support_inbound_routes",
        ].includes(table)
      ) {
        throw new Error(`Unexpected dispatch table ${pathname}`);
      }

      const query = client.from(table);
      const headers = new Headers(init?.headers);
      const counted = headers.get("prefer")?.includes("count=exact");
      const select = searchParams.get("select");

      if (
        init?.method === "POST" &&
        table === "workflow_dispatch_requests" &&
        searchParams.get("on_conflict") === "tenant_id,idempotency_key" &&
        headers.get("prefer")?.includes("resolution=ignore-duplicates")
      ) {
        query.upsert(
          z
            .record(z.string(), z.json())
            .parse(await new Response(init.body).json()),
          { onConflict: "tenant_id,idempotency_key", ignoreDuplicates: true },
        );
      } else if (
        init?.method === "PATCH" &&
        (table === "workflow_dispatch_requests" ||
          table === "email_inbound_messages")
      ) {
        query.update(
          z
            .record(z.string(), z.json())
            .parse(await new Response(init.body).json()),
          counted ? { count: "exact" } : {},
        );
      } else if (init?.method !== "GET" || !select) {
        throw new Error(`Unexpected dispatch operation on ${table}`);
      }

      if (select !== null) {
        query.select(select);
      }

      for (const [field, value] of searchParams) {
        if (
          field === "select" ||
          (field === "on_conflict" && init.method === "POST")
        ) {
          continue;
        }

        if (field === "order") {
          for (const term of value.split(",")) {
            if (!/^[a-z_]+\.(asc|desc)$/.test(term)) {
              throw new Error("Expected dispatch sort direction");
            }

            query.order(readText(term.split(".")[0]), {
              ascending: term.endsWith(".asc"),
            });
          }
        } else if (field === "limit" && /^\d+$/.test(value)) {
          query.limit(Number.parseInt(value, 10));
        } else if (value.startsWith("eq.")) {
          query.eq(field, value.slice(3));
        } else if (value.startsWith("gt.")) {
          query.gt(field, value.slice(3));
        } else if (value.startsWith("neq.")) {
          query.neq(field, value.slice(4));
        } else if (value.startsWith("lte.")) {
          query.lte(field, value.slice(4));
        } else if (/^in\.\([a-zA-Z0-9_,/-]+\)$/.test(value)) {
          query.in(field, value.slice(4, -1).split(","));
        } else if (value === "is.null") {
          query.is(field, null);
        } else if (value === "not.is.null") {
          query.not(field, "is", null);
        } else {
          throw new Error(`Unexpected dispatch filter ${field}`);
        }
      }

      const single =
        headers.get("accept") === "application/vnd.pgrst.object+json";

      const returning =
        select !== null &&
        (init.method !== "GET" ||
          (table === "workflow_dispatch_requests" && searchParams.has("id")));

      let answer;

      if (single) {
        answer = await query.single();
      } else if (returning) {
        answer = await query.maybeSingle();
      } else {
        answer = await query;
      }

      if (answer.error !== null) {
        transportFailures.push(answer.error);

        return Response.json(answer.error, { status: 400 });
      }

      const responseHeaders = new Headers();

      if (counted) {
        responseHeaders.set(
          "content-range",
          `*/${readInteger(readRow(answer).count)}`,
        );
      }

      if (returning && !single) {
        return Response.json(answer.data === null ? [] : [answer.data], {
          headers: responseHeaders,
        });
      }

      return Response.json(answer.data, { headers: responseHeaders });
    } catch (error) {
      if (error !== releaseUnavailable) {
        transportFailures.push(error);
      }

      throw error;
    }
  };
}

export function dispatchClient(
  client: ReturnType<typeof serviceClient>,
  role: "service" | "session" = "service",
) {
  return createFakeSupabaseClient(dispatchTransport(() => client, role));
}

export function inboundRecovery(
  dispatcher: Dispatcher,
): DispatchRecoveryScanDeps["inboundRecovery"] {
  return {
    dispatchInboundMessage: (db, tenant, row, email) =>
      dispatchInboundMessage(db, tenant, row, email, dispatcher),
  };
}

export function recoveryDeps(
  client: ReturnType<typeof serviceClient>,
  dispatcher: Dispatcher,
): DispatchRecoveryScanDeps {
  return {
    client: dispatchClient(client),
    dispatcher,
    inboundRecovery: inboundRecovery(dispatcher),
  };
}

const summaryTables = new Set([
  "workflow_notification_policies",
  "email_inbound_messages",
  "support_inbound_routing_reviews",
  "support_audit_log",
  "support_messages",
]);

function summaryTransport(
  session: ReturnType<typeof serviceClient>,
): typeof fetch {
  return async (input, init) => {
    const { origin, pathname, searchParams } = postgrestRequestUrl(input);

    if (origin !== FAKE_SUPABASE_URL) {
      throw new Error("Unexpected summary origin");
    }

    if (
      pathname === "/rest/v1/rpc/admin_inbound_processing_issues" &&
      init?.method === "POST"
    ) {
      const params = z
        .object({ p_tenant_id: z.guid(), p_after_id: z.guid().nullable() })
        .parse(await new Response(init.body).json());

      const { data, error } = await session.rpc(
        "admin_inbound_processing_issues",
        params,
      );

      return Response.json(error ?? data, { status: error ? 400 : 200 });
    }

    if (
      pathname === "/rest/v1/rpc/admin_unread_mail_reasons" &&
      init?.method === "POST"
    ) {
      const params = z
        .object({
          p_tenant_id: z.guid(),
          p_inbound_email_ids: z.array(z.guid()),
        })
        .parse(await new Response(init.body).json());

      const { data, error } = await session.rpc(
        "admin_unread_mail_reasons",
        params,
      );

      return Response.json(error ?? data, { status: error ? 400 : 200 });
    }

    if (pathname === "/rest/v1/rpc/admin_workflow_run_summaries") {
      const { data, error } = await session.rpc(
        "admin_workflow_run_summaries",
        {},
      );

      return Response.json(error ?? data, { status: error ? 400 : 200 });
    }

    const table = /^\/rest\/v1\/([a-z_]+)$/.exec(pathname)?.[1];

    if (init?.method !== "GET" || !table || !summaryTables.has(table)) {
      throw new Error(`Unexpected summary request ${pathname}`);
    }

    let query = session.from(table).select(searchParams.get("select") ?? "*");

    for (const [column, filter] of searchParams) {
      if (column === "select") {
        continue;
      }

      const [op, value = ""] = filter.split(/\.(.*)/s);

      if (column === "order" && filter === "id.asc") {
        query = query.order("id");
      } else if (column === "limit" && /^\d+$/.test(filter)) {
        query = query.limit(Number(filter));
      } else if (column === "id" && op === "gt") {
        query = query.gt(column, value);
      } else if (op === "eq") {
        query = query.eq(column, value);
      } else if (op === "gte") {
        query = query.gte(column, value);
      } else if (op === "in") {
        query = query.in(column, value.slice(1, -1).split(","));
      } else if (filter === "is.null") {
        query = query.is(column, null);
      } else {
        throw new Error(`Unexpected summary filter ${column}=${filter}`);
      }
    }

    const single =
      new Headers(init.headers).get("accept") ===
      "application/vnd.pgrst.object+json";

    const { data, error } = single ? await query.maybeSingle() : await query;

    return Response.json(error ?? data, { status: error ? 400 : 200 });
  };
}

export function summaryClient(session: ReturnType<typeof serviceClient>) {
  return createFakeSupabaseClient(summaryTransport(session));
}
