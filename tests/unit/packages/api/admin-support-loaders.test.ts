import { offlineRequests } from "./admin/staff-requests";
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
import type * as Service from "../../../../packages/api/src/admin/support/service";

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

  it("does not read contacts or intake for an unauthorized role", async () => {
    getAuthContextMock.mockResolvedValue({
      ...authContext,
      role: "donor",
      memberships: membershipsForRole("donor", "tenant-1"),
    });
    await expect(loadSupportContacts()).rejects.toThrow("Forbidden");
    await expect(loadSupportTicketIntake()).rejects.toThrow("Forbidden");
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
    const model = await loadSupportTicketList(
      new URLSearchParams("queueId=donor_care&status=open"),
    );

    expect(model).toMatchObject({ tickets: [{ id: "SUP-2" }] });
    expect(getSupportSummaryMock).not.toHaveBeenCalled();
    expect(getSupportMetadataMock).toHaveBeenCalledWith(
      sessionClient,
      "tenant-1",
    );
    expect(listSupportTicketsMock).toHaveBeenCalledWith(
      sessionClient,
      "tenant-1",
      {
        queueId: "donor_care",
        status: "open",
      },
    );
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
