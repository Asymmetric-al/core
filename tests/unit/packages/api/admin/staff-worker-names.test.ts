import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { serviceClient } from "./staff-clients";
import { NextRequest } from "next/server";
import { z } from "zod";

import type { JsonObject } from "@asym/database/types";
import {
  createFakeSupabaseClient,
  postgrestRequestUrl,
} from "../../../../../packages/api/tests/fixtures/fake-supabase-client";
import {
  staffGiftReaderResponse,
  staffGiftReaderRows,
} from "../../../../../packages/api/tests/fixtures/staff-gift-readers";
import {
  standardWorker,
  workerNamesResponse,
} from "../../../../../packages/api/tests/fixtures/worker-names";
import type { WorkerRow } from "../../../../../packages/api/tests/fixtures/worker-names";
import { staffWorkerName } from "../../../../../packages/api/src/shared/staff-worker-name";
import { crmPersonRecordDocument } from "./crm-person-record-document";
import {
  OTHER_TENANT,
  TENANT,
  administrator,
  callerFetch,
  callerHeaders,
} from "./organization-funds-fixture";
import { staffReportAnswer } from "./staff-report-document";

import { loadDesignationSetData } from "../../../../../packages/api/src/admin/contribution-operations/operations";
import { GET as contributionSheet } from "../../../../../packages/api/src/admin/contribution-operations/route";
import { loadSharedContributionRowInputs } from "../../../../../packages/api/src/admin/contribution-shared/row-inputs";
import { GET as contributionList } from "../../../../../packages/api/src/admin/contributions";
import { GET as crmList } from "../../../../../packages/api/src/admin/crm";
import { GET as crmRecord } from "../../../../../packages/api/src/admin/crm/detail";
import { GET as crmReport } from "../../../../../packages/api/src/admin/crm/reports";

const uuid = (kind: string, n: number) =>
  `${kind.repeat(8)}-0000-4000-8000-${String(n).padStart(12, "0")}`;

type Login = { name: string; member: boolean };

type Person = {
  key: string;
  worker: WorkerRow;
  login: Login | null;
  staffSee: string | null;
};

function person(
  n: number,
  key: string,
  [security_level, display_name, public_alias]: [
    string | null,
    string | null,
    string | null,
  ],
  login: Login | null,
  staffSee: string | null,
): Person {
  return {
    key,
    worker: {
      id: uuid("a", n),
      tenant_id: TENANT,
      party: { security_level, display_name, public_alias },
    },
    login,
    staffSee,
  };
}

const signedIn = (name: string) => ({ name, member: true });
const lapsed = (name: string) => ({ name, member: false });

const PEOPLE: Person[] = [
  person(
    1,
    "imported",
    ["standard", "Esther Imported", null],
    null,
    "Esther Imported",
  ),
  person(
    2,
    "renamed",
    ["standard", "Samuel Party", "Sam P."],
    signedIn("sam_login_1987"),
    "Samuel Party",
  ),
  person(
    3,
    "lapsed",
    ["sensitive", "Daniel Lapsed", null],
    lapsed("Danny Login"),
    "Daniel Lapsed",
  ),
  person(
    4,
    "nameless",
    ["standard", " ", "Willow"],
    signedIn("Nameless Login"),
    "Name not set",
  ),
  person(
    5,
    "restricted with a login",
    ["restricted", "Hidden Rowan", "Cedar"],
    signedIn("Rowan Login"),
    "Cedar",
  ),
  person(
    6,
    "restricted without a login",
    ["restricted", "Hidden Ash", "Juniper"],
    null,
    "Juniper",
  ),
  person(
    7,
    "high risk with a login",
    ["high_risk", "Hidden Birch", "Aspen"],
    signedIn("Birch Login"),
    "Aspen",
  ),
  person(
    8,
    "high risk without an alias",
    ["high_risk", "Hidden Elm", null],
    null,
    "Name withheld",
  ),
  person(
    9,
    "at an unknown safety level",
    ["unreviewed", "Hidden Oak", null],
    signedIn("Oak Login"),
    "Name withheld",
  ),
  {
    key: "with no readable Party",
    worker: { id: uuid("a", 10), tenant_id: TENANT, party: null },
    login: signedIn("Unread Login"),
    staffSee: "Name withheld",
  },
  {
    key: "of another organization",
    worker: standardWorker(uuid("a", 11), OTHER_TENANT, "Foreign Worker"),
    login: null,
    staffSee: null,
  },
];

const NEVER_SHOWN = [
  "Hidden ",
  "Foreign Worker",
  "Former member",
  "@login.test",
  ...PEOPLE.flatMap(({ login }) => (login ? [login.name] : [])),
];

const GIVER = uuid("d", 99);

const loginId = (at: Person) => at.worker.id.replaceAll("a", "b");
const partyId = (at: Person) => at.worker.id.replaceAll("a", "c");
const recordOf = (at: Person) => at.worker.id.replaceAll("a", "d");
const giftOf = (at: Person) => at.worker.id.replaceAll("a", "e");
const withLogin = PEOPLE.filter(({ login }) => login);

const tables = new Map<string, JsonObject[]>(
  Object.entries({
    donations: PEOPLE.map((at) => ({
      id: giftOf(at),
      tenant_id: TENANT,
      donor_id: GIVER,
      missionary_id: at.worker.id,
      fund_id: null,
      amount: 5000,
      currency: "usd",
      status: "completed",
      intake_format: null,
      donation_type: "one_time",
      gift_date: "2026-12-01",
      created_at: "2026-12-01T00:00:00.000Z",
      updated_at: "2026-12-01T00:00:00.000Z",
      is_anonymous: false,
      giver_withheld: false,
      pledge_linked: false,
    })),
    donors: [
      ...PEOPLE.flatMap((at) =>
        at.worker.tenant_id === TENANT
          ? [{ id: partyId(at), ministry_assignment_id: null }]
          : [],
      ),
      ...PEOPLE.map((at) => ({
        id: recordOf(at),
        ministry_assignment_id: at.worker.id,
      })),
      { id: GIVER, ministry_assignment_id: null },
    ].map((row) => ({
      ...row,
      tenant_id: TENANT,
      party_id: row.id,
      name: "Ann Giver",
      email: "ann@giver.test",
      phone: null,
      location: null,
      organization: null,
      title: null,
      type: "individual",
      status: "active",
      tags: [],
      notes: null,
      last_gift_date: null,
      total_given: 0,
      created_at: "2026-01-01T00:00:00.000Z",
      updated_at: "2026-01-01T00:00:00.000Z",
    })),
    account_links: withLogin.map((at) => ({
      tenant_id: at.worker.tenant_id,
      party_id: partyId(at),
      user_id: loginId(at),
    })),
    profiles: withLogin.map((at) => ({
      id: loginId(at),
      display_name: at.login?.name ?? null,
      full_name: at.login?.name ?? null,
      first_name: null,
      last_name: null,
      email: `${at.worker.id}@login.test`,
    })),
  }),
);

const NO_ROWS = new Set([
  "audit_logs",
  "contribution_adjustments",
  "contribution_approval_policies",
  "contribution_correction_requests",
  "contribution_corrections",
  "contribution_operation_audit_events",
  "contribution_receipt_delivery_policies",
  "donor_pledges",
  "email_send_logs",
  "field_policies",
  "funds",
  "posted_gifts",
  "staged_gift_allocations",
  "staged_gifts",
]);

const NO_ANSWER = new Set([
  "crm_donor_posted_summaries",
  "crm_duplicate_pairs",
  "posted_gift_effective_lines_for_staff",
  "staff_donor_activities",
  "staff_person_communications",
  "staff_pledge_givers",
  "staff_receipt_delivery_states",
]);

const linkTableReads: string[] = [];

const workerParty = z
  .object({
    display_name: z.string().nullable(),
    public_alias: z.string().nullable(),
    security_level: z.string().nullable(),
  })
  .nullable();

const ownWorkers = PEOPLE.flatMap(({ worker }) =>
  worker.tenant_id === TENANT ? [worker] : [],
);

async function answer(url: URL, request: Request): Promise<Response> {
  const asked = z.string().parse(url.pathname.split("/").at(-1));
  const giftList = asked === "staff_gift_list";
  const name = giftList ? "donations" : asked;

  if (url.pathname.includes("/rpc/") && !giftList) {
    const args: unknown = await request.json();

    if (name === "crm_party_rows") {
      if (url.searchParams.get("party_id")?.startsWith("in.")) {
        return Response.json(
          ownWorkers.map(({ id, party }) => ({
            worker_id: id,
            display_name: staffWorkerName(workerParty.parse(party)),
            lifecycle_status: "active",
          })),
        );
      }

      const id = url.searchParams.get("party_id")?.slice(3);
      const worker = PEOPLE.find((at) => partyId(at) === id);

      if (worker && worker.worker.tenant_id !== TENANT) {
        return Response.json([]);
      }

      const shown = worker
        ? staffWorkerName(workerParty.parse(worker.worker.party))
        : "Ann Giver";

      const named = !worker || shown === worker.worker.party?.display_name;

      return Response.json([
        {
          tenant_id: TENANT,
          party_id: id,
          donor_id: named ? id : null,
          display_name: shown,
          party_kind: "person",
          lifecycle_status: "active",
          has_login: false,
          org_type: null,
          email: null,
          phone: null,
          location: null,
          tags: named ? [] : null,
        },
      ]);
    }

    if (name === "staff_giving_report_snapshot") {
      return staffReportAnswer(
        { donations: tables.get("donations"), missionaries: ownWorkers },
        args,
      );
    }

    if (name === "staff_crm_person_record") {
      return Response.json(
        crmPersonRecordDocument(
          { ...Object.fromEntries(tables), missionaries: ownWorkers },
          args,
        ),
      );
    }

    const gifts = staffGiftReaderRows(
      name,
      args,
      Object.fromEntries(tables),
      TENANT,
    );

    if (gifts) {
      return staffGiftReaderResponse(gifts, request.headers);
    }

    if (!NO_ANSWER.has(name)) {
      throw new Error(`Unexpected function ${name}`);
    }

    return Response.json([]);
  }

  if (name === "donation_crm_links") {
    linkTableReads.push(url.href);

    return Response.json(
      { code: "42501", message: "permission denied" },
      { status: 403 },
    );
  }

  if (name === "missionaries") {
    return url.searchParams.get("select") === "id,party_id"
      ? Response.json(
          PEOPLE.map((at) => ({ id: at.worker.id, party_id: partyId(at) })),
        )
      : workerNamesResponse(
          url,
          PEOPLE.map(({ worker }) => worker),
        );
  }

  const stored = tables.get(name);

  if (!stored && !NO_ROWS.has(name)) {
    throw new Error(`Unexpected read ${name}`);
  }

  const rows = (stored ?? []).filter((row) =>
    [...url.searchParams].every(([column, term]) => {
      if (term.startsWith("eq.")) {
        return row[column] === term.slice(3);
      }

      return (
        !term.startsWith("in.(") ||
        term
          .slice(4, -1)
          .split(",")
          .some((value) => value === row[column])
      );
    }),
  );

  if (request.headers.get("accept") === "application/vnd.pgrst.object+json") {
    return rows[0]
      ? Response.json(rows[0])
      : Response.json({ code: "PGRST116", message: "no row" }, { status: 406 });
  }

  return Response.json(rows.slice(Number(url.searchParams.get("offset") ?? 0)));
}

function serviceKeyClient() {
  return createFakeSupabaseClient(
    async (input, init) =>
      await answer(postgrestRequestUrl(input), new Request(input, init)),
  );
}

function staffRequest(path: string) {
  return new NextRequest(`http://admin.test${path}`, {
    headers: callerHeaders(administrator),
  });
}

async function bodyOf(response: Response) {
  const text = await response.text();
  expect(response.status, text).toBe(200);

  return { text, json: z.looseObject({}).parse(JSON.parse(text)) };
}

type Shown = { names: Map<string, string | null>; text: string };

const nullableName = z.string().nullable();

const SURFACES: [string, () => Promise<Shown>][] = [
  [
    "the Contributions list",
    async () => {
      const { text, json } = await bodyOf(
        await contributionList(staffRequest("/api/admin/contributions")),
      );

      const { rows } = z
        .object({
          rows: z.array(
            z.object({ id: z.string(), missionaryName: nullableName }),
          ),
        })
        .parse(json);

      return {
        text,
        names: new Map(
          PEOPLE.map((at) => [
            at.key,
            rows.find((row) => row.id === giftOf(at))?.missionaryName ?? null,
          ]),
        ),
      };
    },
  ],
  [
    "the contribution sheet",
    async () => {
      const names = new Map<string, string | null>();
      const texts: string[] = [];

      for (const at of PEOPLE) {
        const { text, json } = await bodyOf(
          await contributionSheet(
            staffRequest(`/api/admin/contribution-operations/${giftOf(at)}`),
            { params: Promise.resolve({ contributionId: giftOf(at) }) },
          ),
        );

        const { contribution } = z
          .object({
            contribution: z.object({
              designations: z.object({
                lines: z.array(z.object({ missionaryName: nullableName })),
              }),
            }),
          })
          .parse(json);

        names.set(
          at.key,
          contribution.designations.lines[0]?.missionaryName ?? null,
        );
        texts.push(text);
      }

      return { names, text: texts.join("\n") };
    },
  ],
  [
    "the CRM list's owner",
    async () => {
      const { text, json } = await bodyOf(
        await crmList(staffRequest("/api/admin/crm")),
      );

      const { rows } = z
        .object({
          rows: z.array(
            z.object({ id: z.string(), assignedMissionaryName: nullableName }),
          ),
        })
        .parse(json);

      return {
        text,
        names: new Map(
          PEOPLE.map((at) => [
            at.key,
            rows.find((row) => row.id === recordOf(at))
              ?.assignedMissionaryName ?? null,
          ]),
        ),
      };
    },
  ],
  [
    "the name on a CRM record",
    async () => {
      const names = new Map<string, string | null>();
      const texts: string[] = [];

      for (const at of PEOPLE) {
        const response = await crmRecord(
          staffRequest(`/api/admin/crm/records/${partyId(at)}`),
        );

        if (at.worker.tenant_id !== TENANT) {
          expect(response.status).toBe(404);
          names.set(at.key, null);
          continue;
        }

        const { text, json } = await bodyOf(response);

        const { donor } = z
          .object({ donor: z.object({ name: z.string() }) })
          .parse(json);

        names.set(at.key, donor.name);
        texts.push(text);
      }

      return { names, text: texts.join("\n") };
    },
  ],
  [
    "the gifts on a CRM record",
    async () => {
      const { text, json } = await bodyOf(
        await crmRecord(staffRequest(`/api/admin/crm/records/${GIVER}`)),
      );

      const { giftHistory } = z
        .object({
          giftHistory: z.array(
            z.object({ id: z.string(), missionaryName: nullableName }),
          ),
        })
        .parse(json);

      return {
        text,
        names: new Map(
          PEOPLE.map((at) => [
            at.key,
            giftHistory.find((row) => row.id === giftOf(at))?.missionaryName ??
              null,
          ]),
        ),
      };
    },
  ],
  [
    "the owner on a CRM record",
    async () => {
      const names = new Map<string, string | null>();
      const texts: string[] = [];

      for (const at of PEOPLE) {
        const { text, json } = await bodyOf(
          await crmRecord(
            staffRequest(`/api/admin/crm/records/${recordOf(at)}`),
          ),
        );

        const { donor } = z
          .object({ donor: z.object({ missionaryName: nullableName }) })
          .parse(json);

        names.set(at.key, donor.missionaryName);
        texts.push(text);
      }

      return { names, text: texts.join("\n") };
    },
  ],
  [
    "the giving report by worker",
    async () => {
      const { text, json } = await bodyOf(
        await crmReport(
          staffRequest("/api/admin/crm/reports?slice=missionaries"),
        ),
      );

      const { rows } = z
        .object({
          rows: z.array(z.object({ id: z.string(), label: z.string() })),
        })
        .parse(json);

      expect(rows).toHaveLength(PEOPLE.length);

      return {
        text,
        names: new Map(
          PEOPLE.map((at) => {
            const label = rows.find((row) => row.id === at.worker.id)?.label;

            return [
              at.key,
              label === "Unnamed missionary" ? null : (label ?? null),
            ];
          }),
        ),
      };
    },
  ],
  [
    "the contribution sheet's worker lookup on the service key",
    async () => {
      const { missionaries } = await loadDesignationSetData({
        supabaseAdmin: serviceKeyClient(),
        tenantId: TENANT,
        stagedGiftId: null,
        donationFundId: null,
        extraFundIds: [],
        extraMissionaryIds: PEOPLE.map(({ worker }) => worker.id),
      });

      return {
        text: JSON.stringify(missionaries),
        names: new Map(
          PEOPLE.map((at) => [
            at.key,
            missionaries.find((row) => row.id === at.worker.id)?.display_name ??
              null,
          ]),
        ),
      };
    },
  ],
  [
    "the shared gift rows on the service key",
    async () => {
      const { missionaryLabelsById } = await loadSharedContributionRowInputs(
        serviceKeyClient(),
        {
          tenantId: TENANT,
          donations: [],
          stagedGifts: [],
          extraMissionaryIds: PEOPLE.map(({ worker }) => worker.id),
        },
      );

      return {
        text: JSON.stringify([...missionaryLabelsById]),
        names: new Map(
          PEOPLE.map((at) => [
            at.key,
            missionaryLabelsById.get(at.worker.id) ?? null,
          ]),
        ),
      };
    },
  ],
];

const refused: unknown[] = [];

beforeEach(() => {
  const staff = callerFetch(administrator, answer);

  vi.stubGlobal(
    "fetch",
    async (input: RequestInfo | URL, init?: RequestInit) => {
      try {
        return await staff(input, init);
      } catch (error) {
        refused.push(error);
        throw error;
      }
    },
  );
});

afterEach(() => {
  vi.unstubAllGlobals();

  const errors = refused.splice(0);

  if (errors.length > 0) {
    throw new AggregateError(errors, "The staff session refused a request");
  }
});

afterAll(() => {
  vi.unstubAllEnvs();
});

describe.each(SURFACES)("worker names in %s", (_surface, read) => {
  it("loads without asking for the old CRM link table", async () => {
    linkTableReads.length = 0;
    await expect(read()).resolves.toBeDefined();
    expect(linkTableReads).toEqual([]);
  });

  it("names every worker by their Party, and a hidden or unread one by the alias or as withheld", async () => {
    const { names } = await read();

    expect(Object.fromEntries(names)).toEqual(
      Object.fromEntries(PEOPLE.map((at) => [at.key, at.staffSee])),
    );
  });

  it("returns no login name, no hidden worker's own name and nothing of another organization's worker", async () => {
    const { text } = await read();

    expect(NEVER_SHOWN.filter((name) => text.includes(name))).toEqual([]);
    expect(serviceClient).not.toHaveBeenCalled();
  });
});

describe("a gift that reaches its worker only through the fund's owner (FR-137)", () => {
  const fundOf = (at: Person) => at.worker.id.replaceAll("a", "f");
  const gifts = tables.get("donations") ?? [];

  beforeAll(() => {
    tables.set(
      "donations",
      gifts.map((gift, index) => ({
        ...gift,
        missionary_id: null,
        fund_id: PEOPLE.map(fundOf)[index],
      })),
    );
    tables.set(
      "funds",
      PEOPLE.map((at) => ({
        id: fundOf(at),
        tenant_id: TENANT,
        name: "Support fund",
        missionary_id: at.worker.id,
        goal_amount: null,
        start_date: null,
        end_date: null,
        system_purpose: null,
        fund_kind: "missionary",
        restriction_class: null,
      })),
    );
  });

  afterAll(() => {
    tables.set("donations", gifts);
    tables.delete("funds");
  });

  it.each(SURFACES.slice(0, 2))(
    "%s names the worker by the same rule",
    async (_surface, read) => {
      const { names, text } = await read();

      expect(Object.fromEntries(names)).toEqual(
        Object.fromEntries(PEOPLE.map((at) => [at.key, at.staffSee])),
      );
      expect(NEVER_SHOWN.filter((name) => text.includes(name))).toEqual([]);
    },
  );
});
