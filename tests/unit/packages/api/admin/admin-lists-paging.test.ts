import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { GET as getLocations } from "../../../../../packages/api/src/admin/locations";
import { GET as getInvitations } from "../../../../../packages/api/src/admin/members/invitations";
import { GET as getPolicies } from "../../../../../packages/api/src/admin/publication-policies";
import { GET_LEGAL_ENTITIES as getLegalEntities } from "../../../../../packages/api/src/admin/workers/read";
import { GET as getEmailTemplates } from "../../../../../packages/api/src/email/templates";
import { GET as getPdfTemplates } from "../../../../../packages/api/src/pdf-templates";
import { strictTableClient } from "../../../../../packages/api/tests/fixtures/strict-table-client";
import { templateRow } from "../pdf-template-row";
import {
  administrator,
  applyReadFilters,
  callerFetch,
  callerHeaders,
  OTHER_TENANT,
  TENANT,
} from "./organization-funds-fixture";

import type { JsonObject } from "@asym/database/types";

const CAP = 1000;
const PAIRS = 601;

type Failure = { code: string; message: string };

type Row = JsonObject & { id: string };

type Place = { id: string; tenant_id: string; pair: number; at: string };

let tables: Record<string, JsonObject[]>;
let requests: URL[];
let beforePage: (page: number) => Failure | null;
const rejected: unknown[] = [];

const uuid = (value: number) =>
  `00000000-0000-4000-8000-${value.toString(16).padStart(12, "0")}`;

function places(tenantId: string): Place[] {
  return Array.from({ length: PAIRS * 2 }, (_, index) => {
    const pair = Math.floor(index / 2);
    const slot = ((pair * 389) % PAIRS) * 2 + (index % 2);

    return {
      id: uuid(slot * 2 + (tenantId === TENANT ? 0 : 1)),
      tenant_id: tenantId,
      pair,
      at: `2026-12-01T00:00:00.${String(999_999 - pair)}+00:00`,
    };
  });
}

function seed(table: string, row: (place: Place) => Row) {
  const own = places(TENANT).map(row);

  tables[table] = [...own, ...places(OTHER_TENANT).map(row)].toSorted(
    (left, right) => (left.id < right.id ? -1 : 1),
  );

  return own;
}

const idsOf = (rows: JsonObject[]) => rows.map((row) => row.id);

const names = (pair: number) => String(pair).padStart(4, "0");

const emailTemplate = ({ id, tenant_id, at }: Place) => ({
  id,
  tenant_id,
  name: "Update",
  description: null,
  category: "campaign",
  builder: "react_email",
  builder_version: null,
  design_json: {},
  html_content: null,
  html_exported_at: null,
  text_content: null,
  text_exported_at: null,
  editor_metadata: {},
  legacy_unlayer_project_id: null,
  default_subject: null,
  default_preheader: null,
  is_active: true,
  is_system: false,
  version: 1,
  created_at: at,
  updated_at: at,
  created_by: null,
});

const pdfTemplate = ({ id, tenant_id, at }: Place) => ({
  ...templateRow({ id, tenant_id, created_at: at, updated_at: at }),
  design: {},
  margins: { top: 72, right: 72, bottom: 72, left: 72 },
  migration_report: {},
});

const location = ({ id, tenant_id, pair }: Place) => ({
  id,
  tenant_id,
  title: `Location ${names(pair)}`,
  sort_key: Math.floor(pair / 100),
});

async function answer(url: URL, request: Request) {
  const name = z.string().parse(url.pathname.split("/").at(-1));

  if (name === "check_staff_session") {
    return Response.json({
      state: "active",
      user_id: administrator.userId,
      session_id: "session",
      proof: "password",
    });
  }

  if (name === "admin_missionary_directory_rows") {
    return Response.json([]);
  }

  requests.push(url);
  const failure = beforePage(requests.length);

  if (failure) {
    return Response.json(failure, { status: 400 });
  }

  const query = strictTableClient(tables, { cap: CAP })
    .from(name)
    .select(url.searchParams.get("select") ?? "*");

  if (request.method === "POST") {
    const args = z
      .strictObject({ p_tenant_id: z.string() })
      .parse(await request.json());

    query.eq("tenant_id", args.p_tenant_id);

    if (!url.searchParams.has("order")) {
      query.order("created_at", { ascending: false }).order("id");
    }
  }

  applyReadFilters(query, url.searchParams);

  const { data, error } = await query;

  return Response.json(error ?? data, { status: error ? 400 : 200 });
}

const send = (
  handler: (request: NextRequest) => Promise<Response>,
  search = "",
) =>
  handler(
    new NextRequest(`https://admin.example.test/api/list${search}`, {
      headers: { ...callerHeaders(administrator) },
    }),
  );

async function list(
  handler: (request: NextRequest) => Promise<Response>,
  key: string,
  search = "",
) {
  const response = await send(handler, search);
  expect(response.status).toBe(200);

  return z
    .array(z.record(z.string(), z.json()))
    .parse(z.looseObject({}).parse(await response.json())[key]);
}

beforeEach(() => {
  tables = {};
  requests = [];
  beforePage = () => null;
  const transport = callerFetch(administrator, answer);
  vi.stubGlobal(
    "fetch",
    async (input: RequestInfo | URL, init?: RequestInit) => {
      try {
        return await transport(input, init);
      } catch (error) {
        rejected.push(error);
        throw error;
      }
    },
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  const errors = rejected.splice(0);

  if (errors.length > 0) {
    throw new AggregateError(errors, "Unexpected offline request");
  }
});

describe("Mission Control lists past the Data API's 1,000-row cap, with a second organization's rows between the caller's", () => {
  it("lists every invitation, newest first, and none of the other organization's", async () => {
    const own = seed(
      "tenant_membership_invitations_list",
      ({ id, tenant_id, at }) => ({ id, tenant_id, created_at: at }),
    );

    const invitations = await list(getInvitations, "invitations");

    expect(idsOf(invitations)).toEqual(idsOf(own));
  });

  it("lists every publication policy, so an automatic one past the cap is not read as review, and answers no id", async () => {
    const lastPair = PAIRS - 1;

    const own = seed("publication_policies", ({ id, tenant_id, pair, at }) => ({
      id,
      tenant_id,
      ministry_assignment_id: id,
      path: "update",
      mode: pair === lastPair ? "automatic" : "review",
      reason: "Trusted",
      set_at: at,
    }));

    const policies = await list(getPolicies, "policies");

    expect(policies.at(-1)).toHaveProperty("mode", "automatic");
    expect(policies).toStrictEqual(
      own.map(({ id: _id, tenant_id: _tenant, ...policy }) => policy),
    );
  });

  it("lists every active email template, newest first", async () => {
    const own = seed("email_templates", emailTemplate);
    tables.email_templates?.push({
      ...emailTemplate({
        id: uuid(999_999),
        tenant_id: TENANT,
        pair: 0,
        at: "2026-12-02T00:00:00+00:00",
      }),
      is_active: false,
    });

    const templates = await list(getEmailTemplates, "templates");

    expect(idsOf(templates)).toEqual(idsOf(own));
  });

  it("returns each template once when two are saved between the first page and the second", async () => {
    const own = seed("email_templates", emailTemplate);

    const byId = own
      .map((row) => row.id)
      .toSorted((left, right) => (left < right ? -1 : 1));

    const read = byId[0];
    const unread = byId.at(-1);
    const savedAt = "2026-12-03T00:00:00+00:00";

    beforePage = (page) => {
      if (page === 2) {
        tables.email_templates =
          tables.email_templates?.map((row) =>
            row.id === read || row.id === unread
              ? { ...row, updated_at: savedAt }
              : row,
          ) ?? [];
      }

      return null;
    };

    const templates = await list(getEmailTemplates, "templates");

    expect(requests.length).toBeGreaterThan(2);
    expect(templates[0]).toMatchObject({ id: unread, updated_at: savedAt });
    expect(idsOf(templates)).toEqual([
      unread,
      ...idsOf(own).filter((id) => id !== unread),
    ]);
  });

  it("lists every PDF template but the archived ones, newest first", async () => {
    const own = seed("pdf_templates", pdfTemplate);
    tables.pdf_templates?.push({
      ...pdfTemplate({
        id: uuid(999_999),
        tenant_id: TENANT,
        pair: 0,
        at: "2026-12-02T00:00:00+00:00",
      }),
      status: "archived",
    });

    const templates = await list(getPdfTemplates, "templates");

    expect(idsOf(templates)).toEqual(idsOf(own));
  });

  it("keeps the PDF filters on every page", async () => {
    const own = seed("pdf_templates", (place) => ({
      ...pdfTemplate(place),
      category: place.pair % 20 === 0 ? "custom" : "tax_receipt",
      status: place.pair % 20 === 1 ? "draft" : "published",
    }));

    const templates = await list(
      getPdfTemplates,
      "templates",
      "?category=tax_receipt&status=published",
    );

    expect(idsOf(templates)).toEqual(
      idsOf(
        own.filter(
          (row) => row.category === "tax_receipt" && row.status === "published",
        ),
      ),
    );
    expect(requests.length).toBeGreaterThan(2);
  });

  it("lists every legal entity by name, then id", async () => {
    const own = seed("legal_entities", ({ id, tenant_id, pair }) => ({
      id,
      tenant_id,
      name: `Entity ${names(pair)}`,
    }));

    const entities = await list(getLegalEntities, "legalEntities");

    expect(entities).toEqual(own.map(({ id, name }) => ({ id, name })));
  });

  it("lists every location by its sort key, title, then id", async () => {
    const own = seed("locations", location);

    const locations = await list(getLocations, "locations");

    expect(idsOf(locations)).toEqual(idsOf(own));

    for (const url of requests) {
      expect(url.searchParams.get("order")).toBe(
        "sort_key.asc,title.asc,id.asc",
      );
    }
  });
});

describe("a page that fails after the first answers the route's own error, never the rows read so far", () => {
  const missing = (table: string) => ({
    code: "PGRST205",
    message: `Could not find the table public.${table}`,
  });

  it.each([
    [
      "email_templates",
      getEmailTemplates,
      emailTemplate,
      missing("email_templates"),
      503,
      /^Internal error$/,
    ],
    [
      "pdf_templates",
      getPdfTemplates,
      pdfTemplate,
      missing("pdf_templates"),
      503,
      /^Internal error$/,
    ],
    [
      "publication_policies",
      getPolicies,
      ({ id, tenant_id, at }: Place) => ({
        id,
        tenant_id,
        ministry_assignment_id: id,
        path: "update",
        mode: "review",
        reason: "Trusted",
        set_at: at,
      }),
      { code: "57014", message: "canceling statement" },
      500,
      /Couldn’t load the publication policies/,
    ],
    [
      "locations",
      getLocations,
      location,
      { code: "57014", message: "canceling statement" },
      500,
      /^Internal error$/,
    ],
  ] as const)("%s", async (table, handler, row, failure, status, text) => {
    seed(table, row);
    beforePage = (page) => (page === 2 ? failure : null);

    const response = await send(handler);

    expect(response.status).toBe(status);
    const body = z.looseObject({}).parse(await response.json());
    expect(body).toHaveProperty("error", expect.stringMatching(text));
    expect(body).not.toHaveProperty("templates");
    expect(body).not.toHaveProperty("policies");
    expect(body).not.toHaveProperty("locations");
    expect(requests).toHaveLength(2);
  });
});
