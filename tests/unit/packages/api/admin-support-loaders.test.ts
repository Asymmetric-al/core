import { offlineRequests } from "./admin/staff-requests";
import { strictReadFetch } from "./admin/organization-funds-fixture";
import { supportHubReadModel } from "@asym/database/collections/support-workspace";
import {
  assert,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { membershipsForRole } from "../../../fixtures/auth-memberships";
import { createSupportLoaders } from "../../../../packages/api/src/admin/support/loaders";
import { createFakeSupabaseClient } from "../../../../packages/api/tests/fixtures/fake-supabase-client";
import type { AuthContext } from "@asym/auth/context";
import type { SupportHubReadModel } from "../../../../packages/api/src/admin/support/types";
import * as Service from "../../../../packages/api/src/admin/support/service";

offlineRequests(async () => {
  throw new Error("Unexpected external request");
});

const createClientMock = vi.fn<() => Promise<typeof sessionClient>>();
const getAuthContextMock = vi.fn<() => Promise<AuthContext>>();
const getSupportSummaryMock = vi.fn<typeof Service.getSupportSummary>();
const getSupportMetadataMock = vi.fn<typeof Service.getSupportMetadata>();
const getSupportTicketMock = vi.fn<typeof Service.getSupportTicket>();
const listSupportTicketsMock = vi.fn<typeof Service.listSupportTickets>();

const listSupportContactsMock = vi.fn<typeof Service.listSupportContacts>();

const {
  loadSupportHubReadModel,
  loadSupportTicketList,
  loadSupportTicketDetail,
  loadSupportContacts,
  loadSupportTicketIntake,
} = createSupportLoaders({
  getAuthContext: getAuthContextMock,
  createClient: createClientMock,
  getSupportSummary: getSupportSummaryMock,
  getSupportMetadata: getSupportMetadataMock,
  getSupportTicket: getSupportTicketMock,
  listSupportContacts: listSupportContactsMock,
  listSupportTickets: listSupportTicketsMock,
});

const authContext: AuthContext = {
  email: null,
  assignment: {
    assignmentId: "00000000-0000-4000-8000-000000000001",
    isTenantAdmin: false,
    membershipRole: "staff" as const,
    revision: "1",
    staffRole: "development" as const,
    tenantId: "tenant-1",
    userId: "user-1",
  },
  isAuthenticated: true,
  // AL-2675: authority is the membership the request acts under.
  memberships: membershipsForRole("staff", "tenant-1"),
  profileId: "profile-1",
  role: "staff",
  tenantId: "tenant-1",
  userId: "user-1",
};

const unexpected = vi.fn<typeof fetch>(async () => {
  throw new Error("Unexpected support request");
});

const sessionClient = createFakeSupabaseClient(unexpected);

afterEach(() => {
  vi.useRealTimers();
  assert.deepEqual(unexpected.mock.calls, []);
});

const ticket = {
  id: "SUP-1",
  queueId: "donor_care",
  status: "open",
  subject: "Receipt",
  priority: "normal",
  channel: "email",
  updatedAt: "2026-05-01T00:00:00.000Z",
  summary: "Missing receipt",
  tags: [],
} satisfies SupportHubReadModel["tickets"][number];

const summary: SupportHubReadModel = {
  contacts: [
    {
      id: "contact-1",
      name: "Maria Chen",
      email: "maria@example.test",
      relationship: "Donor",
      lastSeenAt: "2026-05-01T00:00:00.000Z",
    },
  ],
  generatedAt: "2026-05-01T00:00:00.000Z",
  knowledge: [],
  macros: [],
  queues: [
    { id: "donor_care", label: "Donor Care", description: "Donor support" },
  ],
  tickets: [ticket],
};

describe("admin support server loaders", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    createClientMock.mockResolvedValue(sessionClient);
    getAuthContextMock.mockResolvedValue(authContext);
    getSupportMetadataMock.mockResolvedValue({ ...summary, tickets: [] });
    getSupportSummaryMock.mockResolvedValue(summary);
    getSupportTicketMock.mockResolvedValue(ticket);
    listSupportTicketsMock.mockResolvedValue([{ ...ticket, id: "SUP-2" }]);
  });

  it("loads saved contacts and intake for the authenticated tenant", async () => {
    listSupportContactsMock.mockResolvedValue(summary.contacts);
    await expect(loadSupportContacts()).resolves.toEqual(summary.contacts);
    expect(listSupportContactsMock).toHaveBeenCalledWith(
      sessionClient,
      "tenant-1",
    );
    await expect(loadSupportTicketIntake()).resolves.toEqual({
      contacts: summary.contacts,
      queues: summary.queues,
    });
    expect(getSupportMetadataMock).toHaveBeenCalledWith(
      sessionClient,
      "tenant-1",
    );
  });

  it("rejects unauthorized contact, intake and ticket list reads before creating a client", async () => {
    getAuthContextMock.mockResolvedValue({
      ...authContext,
      role: "donor",
      memberships: membershipsForRole("donor", "tenant-1"),
    });
    await expect(loadSupportContacts()).rejects.toThrow("Forbidden");
    await expect(loadSupportTicketIntake()).rejects.toThrow("Forbidden");
    await expect(loadSupportTicketList(new URLSearchParams())).rejects.toThrow(
      "Forbidden",
    );
    expect(createClientMock).not.toHaveBeenCalled();
    expect(listSupportContactsMock).not.toHaveBeenCalled();
    expect(getSupportMetadataMock).not.toHaveBeenCalled();
  });

  it("loads the Support Hub read model through tenant-scoped package services", async () => {
    await expect(loadSupportHubReadModel()).resolves.toBe(summary);

    expect(getAuthContextMock).toHaveBeenCalledWith();
    expect(getSupportSummaryMock).toHaveBeenCalledWith(
      sessionClient,
      "tenant-1",
    );
  });

  it("loads filtered tickets using the same query vocabulary as the API", async () => {
    const generatedAt = "2026-08-01T09:00:00.000Z";
    vi.useFakeTimers({ toFake: ["Date"], now: new Date(generatedAt) });

    const model = await loadSupportTicketList(
      new URLSearchParams("queueId=donor_care&status=open&search=+receipt+"),
    );

    expect(model).toEqual({
      generatedAt,
      queues: supportHubReadModel.queues,
      tickets: [{ ...ticket, id: "SUP-2" }],
    });
    expect(model.queues).not.toBe(supportHubReadModel.queues);
    expect(getSupportSummaryMock).not.toHaveBeenCalled();
    expect(getSupportMetadataMock).not.toHaveBeenCalled();
    expect(listSupportTicketsMock).toHaveBeenCalledWith(
      sessionClient,
      "tenant-1",
      {
        queueId: "donor_care",
        status: "open",
        search: "receipt",
      },
    );
  });

  it("pages only matching tenant tickets without reading the contact directory", async () => {
    const rowId = (index: number) =>
      `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`;

    const row = (index: number) => ({
      id: rowId(index),
      public_id: `SUP-${index}`,
      tenant_id: authContext.tenantId,
      queue_id: "donor_care",
      status: "open",
      subject: "Receipt",
      summary: "Missing receipt",
      priority: "normal",
      channel: "email",
      updated_at: ticket.updatedAt,
    });

    const contacts = Array.from({ length: 1200 }, (_, index) => ({
      id: rowId(index),
      tenant_id: authContext.tenantId,
      name: `Contact ${index}`,
      email: `contact-${index}@example.test`,
      relationship: "Donor",
      last_seen_at: null,
    }));

    const reads: string[] = [];

    const client = createFakeSupabaseClient(
      strictReadFetch(
        {
          support_contacts: [
            ...contacts,
            { id: rowId(1200), tenant_id: "tenant-2" },
          ],
          support_tickets: [
            ...Array.from({ length: 501 }, (_, index) => row(index)),
            { ...row(501), tenant_id: "tenant-2" },
            { ...row(502), queue_id: "mobilization" },
            { ...row(503), status: "resolved" },
          ],
        },
        (table) => {
          reads.push(table);
        },
      ),
    );

    const loaders = createSupportLoaders({
      ...Service,
      createClient: async () => client,
      getAuthContext: getAuthContextMock,
    });

    const list = await loaders.loadSupportTicketList(
      new URLSearchParams("queueId=donor_care&status=open"),
    );

    expect(list.tickets.map(({ id }) => id)).toEqual(
      Array.from({ length: 501 }, (_, index) => `SUP-${index}`),
    );
    expect(reads).toEqual(Array.from({ length: 3 }, () => "support_tickets"));

    reads.length = 0;
    const intake = await loaders.loadSupportTicketIntake();
    expect(intake.contacts).toHaveLength(1200);
    expect(intake.queues).toEqual(list.queues);
    expect(reads).toEqual(Array.from({ length: 4 }, () => "support_contacts"));
  });

  it("loads a focused ticket detail with shared support metadata", async () => {
    await expect(loadSupportTicketDetail("SUP-1")).resolves.toMatchObject({
      ticket: { id: "SUP-1" },
      contacts: summary.contacts,
      queues: summary.queues,
    });

    expect(getSupportSummaryMock).not.toHaveBeenCalled();
    expect(getSupportMetadataMock).toHaveBeenCalledWith(
      sessionClient,
      "tenant-1",
    );
    expect(getSupportTicketMock).toHaveBeenCalledWith(
      sessionClient,
      "tenant-1",
      "SUP-1",
    );
  });
});
