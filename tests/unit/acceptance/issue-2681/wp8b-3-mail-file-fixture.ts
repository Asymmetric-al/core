import { createHash, randomUUID } from "node:crypto";
import { expect } from "vitest";
import { Client } from "pg";
import {
  createFakeSupabaseClient,
  postgrestRequestUrl,
  FAKE_SUPABASE_URL,
} from "../../../../packages/api/tests/fixtures/fake-supabase-client";
import { fixtureSessionId } from "../shared/provider-session";
import { readFailure } from "./wp8a-rest1-harness";
import type { serviceClient } from "./wp8b-3-p3-harness";
import {
  asCaller,
  giftIntake,
  giftOf,
  pay,
  role,
  seedTwoTenants,
  staff,
} from "./wp8a-rest2a-harness";
import type { Side } from "./wp8a-rest2a-harness";
import { readRow, readStagedGift, readText } from "./postgres-result";

export const sha = (bytes: Uint8Array) =>
  createHash("sha256").update(bytes).digest("hex");

export function receiptFiles(db: Client) {
  const objects = new Map<string, Uint8Array<ArrayBuffer>>();
  const projections = new Map<string, string>();
  const organizations = new Map<string, Side>();

  const storage = {
    from: (bucket: string) => ({
      info: async (key: string) =>
        objects.has(`${bucket}/${key}`)
          ? {
              data: {
                metadata: {
                  receiptProjection:
                    projections.get(key) ?? sha(new TextEncoder().encode("[]")),
                },
              },
              error: null,
            }
          : { data: null, error: { statusCode: "404" } },
      download: (key: string) => {
        const bytes = objects.get(`${bucket}/${key}`);
        const data = bytes ? new Blob([bytes]) : null;

        return Object.assign(Promise.resolve({ data, error: null }), {
          asStream: async () => ({
            data: data?.stream() ?? null,
            error: null,
          }),
        });
      },
    }),
  };

  async function readyFile(
    tenantId: string,
    stagedGiftId: string,
    factsId?: string,
  ) {
    const result = (
      await db.query(
        `SELECT r.id,r.storage_key,r.facts_id,f.donor_id FROM public.gift_receipt_files r
        JOIN public.gift_receipt_facts f ON (f.tenant_id,f.id)=(r.tenant_id,r.facts_id)
        JOIN public.posted_gifts g ON (g.tenant_id,g.id)=(f.tenant_id,f.posted_gift_id)
        WHERE g.tenant_id=$1 AND g.staged_gift_id=$2 AND ($3::uuid IS NULL OR f.id=$3)`,
        [tenantId, stagedGiftId, factsId ?? null],
      )
    ).rows;

    expect(result[0]).toBeDefined();
    const row = readRow(result[0]);

    const file = {
      id: readText(row.id),
      facts_id: readText(row.facts_id),
      storage_key: readText(row.storage_key),
      donor_id: readText(row.donor_id),
    };

    const bytes = new TextEncoder().encode(`%PDF-1.7\n${file.id}\n%%EOF`);
    objects.set(`gift-files/${file.storage_key}`, bytes);
    expect(
      (
        await db.query(
          "UPDATE public.gift_receipt_files SET status='ready',pending_reason=NULL,rendered_at=now(),sha256=$2,byte_size=$3,prior_delivery_checked_at=coalesce(prior_delivery_checked_at,clock_timestamp()) WHERE id=$1 RETURNING id",
          [file.id, sha(bytes), bytes.length],
        )
      ).rowCount,
    ).toBe(1);

    return file;
  }

  async function posted(
    org: Side,
    {
      email,
      holdFirstReceipt,
      missionary,
    }: { email?: string; holdFirstReceipt?: boolean; missionary?: string } = {},
  ) {
    await db.query("BEGIN");

    try {
      await role(db, null);
      await db.query(
        "UPDATE public.legal_entities SET tax_id='12-3456789' WHERE id=$1 AND tenant_id=$2",
        [org.entity, org.tenant],
      );
      const finance = await staff(db, org, "finance");

      const intake = await giftIntake(db, org, {
        lines: [
          missionary
            ? { missionary, amount: 2500 }
            : { fund: org.fund, amount: 2500 },
        ],
        ...(email && { contact: { email, first: "Mail", last: "Donor" } }),
      });

      const { pi } = await pay(db, intake);
      const staged = await giftOf(db, intake.donationId);
      await role(db, null);
      const stagedId = readRow(staged).id;

      const revision = readText(
        readRow(
          (
            await db.query(
              "SELECT updated_at::text FROM public.staged_gifts WHERE id=$1",
              [stagedId],
            )
          ).rows[0],
        ).updated_at,
      );

      const approved = await asCaller(
        db,
        finance,
        "SELECT public.approve_and_post_staged_gift($1,$2,$3::timestamptz,$4,$5) AS r",
        [
          org.tenant,
          stagedId,
          revision,
          randomUUID(),
          "Approve posted receipt",
        ],
      );

      expect(approved.message).toBeUndefined();
      expect(approved.ok).toBe(true);
      const file = await readyFile(org.tenant, String(stagedId));

      if (holdFirstReceipt === true) {
        const held = await db.query(
          `UPDATE private.receipt_reissues SET mail_disposition='held'
             WHERE tenant_id=$1 AND successor_facts_id=$2 AND previous_facts_id IS NULL
               AND mail_reason='first' AND primary_delivery_id IS NULL AND mail_disposition IS NULL`,
          [org.tenant, file.facts_id],
        );

        expect(
          held.rowCount,
          "The staff sender owns a receipt posted before automatic delivery started",
        ).toBe(1);
      }

      await db.query("COMMIT");

      return {
        tenantId: org.tenant,
        donationId: intake.donationId,
        pi,
        stagedGiftId: readStagedGift(staged).id,
        donorId: file.donor_id,
        fileId: file.id,
        key: file.storage_key,
      };
    } catch (error) {
      await db.query("ROLLBACK");
      throw error;
    }
  }

  async function side(label: string) {
    await db.query("BEGIN");
    let org: Side;

    try {
      org = (await seedTwoTenants(db)).A;
      await db.query("COMMIT");
    } catch (error) {
      await db.query("ROLLBACK");
      throw error;
    }

    organizations.set(org.tenant, org);

    const email = `p5b-${label.toLowerCase()}-${randomUUID()}@example.test`;

    const result = await posted(org, { email, holdFirstReceipt: true });

    return {
      tenant: org.tenant,
      donor: result.donorId,
      email,
      donation: result.donationId,
      gift: result.stagedGiftId,
    };
  }

  async function nextGift(first: {
    tenant: string;
    donor: string;
    email: string;
  }) {
    const org = organizations.get(first.tenant);

    if (!org) {
      throw new Error("Missing receipt fixture organization.");
    }

    const result = await posted(org, {
      email: first.email,
      holdFirstReceipt: true,
    });

    expect(result.donorId).toBe(first.donor);

    return { gift: result.stagedGiftId, donation: result.donationId };
  }

  return { objects, projections, storage, side, nextGift, posted, readyFile };
}

export async function receiptSessionRequest(
  url: string,
  actor: { user: string; tenant: string; assignment: string },
  membership: "staff" | "donor",
  input: RequestInfo | URL,
  init?: RequestInit,
) {
  const { origin, pathname, searchParams } = postgrestRequestUrl(input);
  const headers = new Headers(init?.headers);

  const expected =
    membership === "staff"
      ? "Bearer caller-jwt"
      : "Bearer donor-receipt-session";

  if (
    origin !== FAKE_SUPABASE_URL ||
    headers.get("apikey") !== `${membership}-receipt-public` ||
    headers.get("authorization") !== expected
  ) {
    throw new Error("Unexpected receipt caller credentials");
  }

  if (init?.method === "GET" && pathname === "/auth/v1/user") {
    return Response.json({ id: actor.user, aud: "authenticated", email: null });
  }

  if (
    init?.method === "GET" &&
    pathname === "/rest/v1/profiles" &&
    searchParams.get("user_id") === `eq.${actor.user}` &&
    searchParams.get("select") === "id"
  ) {
    return Response.json({ id: actor.user });
  }

  if (
    init?.method === "POST" &&
    pathname === "/rest/v1/rpc/current_user_assignments"
  ) {
    return Response.json([
      {
        id: actor.assignment,
        user_id: actor.user,
        tenant_id: actor.tenant,
        role: membership,
        staff_role: membership === "staff" ? "finance" : null,
        is_tenant_admin: false,
        updated_at: "2026-11-01T00:00:00Z",
      },
    ]);
  }

  const fn =
    membership === "staff"
      ? "staff_receipt_file_projection"
      : "donor_own_receipt_file_download";

  const argument =
    membership === "staff" ? "p_contribution_id" : "p_posted_gift_id";

  if (
    init?.method !== "POST" ||
    pathname !== `/rest/v1/rpc/${fn}` ||
    searchParams.size !== 0 ||
    headers.get("x-asym-tenant") !== actor.tenant ||
    headers.get("x-asym-assignment") !== actor.assignment
  ) {
    throw new Error(`Unexpected receipt session request ${pathname}`);
  }

  const args = readRow(await new Response(init.body).json());

  if (Object.keys(args).length !== 1) {
    throw new Error("Expected a single receipt lookup argument");
  }

  const id = readText(args[argument]);
  const c = new Client({ connectionString: url });
  await c.connect();

  try {
    await c.query("BEGIN");

    const sessionId = await fixtureSessionId(
      c,
      "authenticated",
      actor.user,
      actor.tenant,
    );

    await c.query(
      `SELECT set_config('request.jwt.claims', $1, true),
                    set_config('request.jwt.claim.sub', '', true),
                    set_config('request.headers', $2, true),
                    set_config('app.current_tenant_id', '', true)`,
      [
        JSON.stringify({
          session_id: sessionId,
          sub: actor.user,
          role: "authenticated",
        }),
        JSON.stringify({
          "x-asym-tenant": actor.tenant,
          "x-asym-assignment": actor.assignment,
        }),
      ],
    );
    await c.query("SET LOCAL ROLE authenticated");

    const res = await c.query(`SELECT * FROM public.${fn}(${argument} => $1)`, [
      id,
    ]);

    await c.query("COMMIT");

    return Response.json(res.rows);
  } catch (error) {
    await c.query("ROLLBACK").catch(() => undefined);
    const pgErr = readFailure(error);

    return Response.json(
      {
        code: pgErr.code ?? "P0001",
        message: pgErr.message ?? String(error),
      },
      { status: 400 },
    );
  } finally {
    await c.end();
  }
}

type ReceiptData = {
  from: ReturnType<typeof serviceClient>["from"];
  rpc: (
    name: string,
    args: ReturnType<typeof readRow>,
  ) => Promise<{ data: unknown; error: unknown }>;
  storage?: ReturnType<typeof receiptFiles>["storage"];
};

export function receiptTransport() {
  const transportFailures: unknown[] = [];

  function verifyTransport() {
    if (transportFailures.length > 0) {
      throw new AggregateError(
        transportFailures.splice(0),
        "Unexpected Supabase requests",
      );
    }
  }

  function receiptFetch(
    client: ReceiptData,
    scope: "receipt" | "resend",
    plannedError?: Error,
  ): typeof fetch {
    return async (input, init) => {
      try {
        const { origin, pathname, searchParams } = postgrestRequestUrl(input);

        if (origin !== FAKE_SUPABASE_URL) {
          throw new Error("Unexpected Supabase origin");
        }

        const object =
          /^\/storage\/v1\/object\/(info\/)?gift-files\/(.+)$/.exec(pathname);

        if (
          object &&
          client.storage &&
          init?.method === "GET" &&
          !searchParams.size
        ) {
          const bucket = client.storage.from("gift-files");
          const key = decodeURIComponent(readText(object[2]));

          if (object[1]) {
            const { data, error } = await bucket.info(key);

            return error
              ? Response.json(error, { status: 404 })
              : Response.json(data);
          }

          const { data } = await bucket.download(key);

          return data
            ? new Response(data)
            : Response.json(
                { statusCode: "404", message: "File not found" },
                { status: 404 },
              );
        }

        if (pathname.startsWith("/rest/v1/rpc/")) {
          const name = /^\/rest\/v1\/rpc\/([a-z_]+)$/.exec(pathname)?.[1];

          if (
            init?.method !== "POST" ||
            searchParams.size !== 0 ||
            !name ||
            ![
              "mail_receipt_clock",
              "tenant_login_emails",
              "mail_delivery_open_anchored",
              "mail_delivery_claim_anchored",
              "mail_delivery_settle_anchored",
              "mail_delivery_repair_anchored",
              "receipt_resend_authorized",
              "record_mail_suppression_audit",
              ...(scope === "resend"
                ? [
                    "record_workflow_dispatch_outcome",
                    "mail_delivery_receipt_request_anchored",
                    "mail_delivery_sweep",
                    "mail_delivery_defer_target_anchored",
                  ]
                : []),
            ].includes(name)
          ) {
            throw new Error(`Unexpected RPC request ${pathname}`);
          }

          const params = readRow(await new Response(init.body).json());
          const { data, error } = await client.rpc(name, params);

          if (error !== null) {
            return Response.json(error, { status: 400 });
          }

          return Response.json(data);
        }

        const table = /^\/rest\/v1\/([a-z_]+)$/.exec(pathname)?.[1];

        if (
          init?.method !== "GET" ||
          !table ||
          ![
            "staged_gifts",
            "contribution_adjustments",
            "donors",
            "profiles",
            "account_links",
            "posted_gifts",
            "email_send_logs",
            "gift_receipt_facts",
            "gift_receipt_files",
            "funds",
            "missionaries",
            "parties",
            "contribution_receipt_delivery_policies",
            ...(scope === "resend" ? ["workflow_dispatch_requests"] : []),
          ].includes(table)
        ) {
          throw new Error(`Unexpected receipt request ${pathname}`);
        }

        const query = client
          .from(table)
          .select(readText(searchParams.get("select")));

        for (const [field, value] of searchParams) {
          if (field === "select") {
            continue;
          }

          if (field === "order") {
            for (const term of value.split(",")) {
              if (!/^[a-z_]+\.(asc|desc)$/.test(term)) {
                throw new Error("Expected receipt sort direction");
              }

              query.order(readText(term.split(".")[0]), {
                ascending: term.endsWith(".asc"),
              });
            }
          } else if (field === "limit" && /^\d+$/.test(value)) {
            query.limit(Number.parseInt(value, 10));
          } else if (value.startsWith("eq.")) {
            query.eq(field, value.slice(3));
          } else if (/^in\.\([a-zA-Z0-9_,-]+\)$/.test(value)) {
            query.in(field, value.slice(4, -1).split(","));
          } else {
            throw new Error(`Unexpected receipt filter ${field}`);
          }
        }

        const single =
          new Headers(init.headers).get("accept") ===
          "application/vnd.pgrst.object+json";

        const answer = single ? await query.single() : await query;

        if (answer.error !== null) {
          return Response.json(answer.error, { status: 400 });
        }

        if (table === "gift_receipt_facts" && Array.isArray(answer.data)) {
          return Response.json(
            answer.data.map((value: unknown) => {
              const row = readRow(value);
              const date = row.gift_date;

              if (!(date instanceof Date)) {
                return row;
              }

              const day = [
                date.getFullYear(),
                String(date.getMonth() + 1).padStart(2, "0"),
                String(date.getDate()).padStart(2, "0"),
              ].join("-");

              return { ...row, gift_date: day };
            }),
          );
        }

        return Response.json(answer.data);
      } catch (error) {
        if (scope !== "resend" || !plannedError || error !== plannedError) {
          transportFailures.push(error);
        }

        throw error;
      }
    };
  }

  function receiptClient(
    client: ReceiptData,
    scope: "receipt" | "resend" = "receipt",
  ) {
    return createFakeSupabaseClient(receiptFetch(client, scope));
  }

  return { receiptClient, receiptFetch, transportFailures, verifyTransport };
}
