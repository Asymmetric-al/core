import type { JsonObject } from "@asym/database/types";

export interface ResendAccount {
  emails: JsonObject[];
  webhooks: JsonObject[];
  domains: JsonObject[];
}

export const SIGNING_SECRET = `whsec_${Buffer.from("fixture signing secret").toString("base64")}`;

export const resendWebhook = (changes: JsonObject = {}): JsonObject => ({
  object: "webhook",
  id: "webhook_1",
  created_at: "2026-12-20 12:00:00.000+00",
  status: "enabled",
  endpoint: "https://elsewhere.example.org/hook",
  events: ["email.received"],
  signing_secret: SIGNING_SECRET,
  ...changes,
});

export const resendDomain = (changes: JsonObject = {}): JsonObject => {
  const name = changes.name ?? "support.example.org";

  return {
    object: "domain",
    id: "domain_1",
    name,
    status: "verified",
    created_at: "2026-12-20T12:00:00.000Z",
    region: "us-east-1",
    capabilities: { sending: "enabled", receiving: "enabled" },
    records: [
      {
        record: "Receiving",
        name: "support",
        value: "inbound.example.test",
        type: "MX",
        ttl: "Auto",
        status: "verified",
        priority: 10,
      },
    ],
    ...changes,
  };
};

export const resendRefusal = (status: number, name: string): Response =>
  Response.json(
    { statusCode: status, name, message: "The provider said no." },
    { status },
  );

function without(row: JsonObject, hidden: string): JsonObject {
  return Object.fromEntries(
    Object.entries(row).filter(([field]) => field !== hidden),
  );
}

function page(rows: JsonObject[], { searchParams }: URL): Response {
  const limit = Number(searchParams.get("limit") ?? 20);
  const after = searchParams.get("after");
  const start = after ? rows.findIndex(({ id }) => id === after) + 1 : 0;

  return Response.json({
    object: "list",
    has_more: start + limit < rows.length,
    data: rows.slice(start, start + limit),
  });
}

function one(rows: JsonObject[], id: string): Response {
  const row = rows.find((candidate) => candidate.id === id);

  return row ? Response.json(row) : resendRefusal(404, "not_found");
}

export function answerAsResend(account: ResendAccount, url: URL): Response {
  const [, kind = "", id] = url.pathname.split("/");

  switch (kind) {
    case "emails": {
      return one(account.emails, id ?? "");
    }

    case "webhooks": {
      return id
        ? one(account.webhooks, id)
        : page(
            account.webhooks.map((row) => without(row, "signing_secret")),
            url,
          );
    }

    case "domains": {
      return id
        ? one(account.domains, id)
        : page(
            account.domains.map((row) => without(row, "records")),
            url,
          );
    }

    default: {
      throw new Error(`Unexpected read ${url.pathname}`);
    }
  }
}
