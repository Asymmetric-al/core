import { beforeEach, describe, expect, it, vi } from "vitest";
import { membershipsForRole } from "../../../fixtures/auth-memberships";

const {
  createClientMock,
  getAuthContextMock,
  getSupportMetadataMock,
  getSupportSummaryMock,
  getSupportTicketMock,
  listSupportTicketsMock,
  listSupportContactsMock,
} = vi.hoisted(() => ({
  createClientMock: vi.fn(),
  getAuthContextMock: vi.fn(),
  getSupportMetadataMock: vi.fn(),
  getSupportSummaryMock: vi.fn(),
  getSupportTicketMock: vi.fn(),
  listSupportTicketsMock: vi.fn(),
  listSupportContactsMock: vi.fn(),
}));

vi.mock("@asym/database/supabase/server", () => ({
  createClient: createClientMock,
}));

vi.mock("@asym/auth/context", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@asym/auth/context")>()),
  getAuthContext: getAuthContextMock,
  requireRole: vi.fn((context, roles: string[]) => {
    if (!context?.isAuthenticated || !context.userId || !context.tenantId) {
      throw new Error("Unauthorized");
    }

    if (!roles.includes(context.role)) {
      throw new Error(`Forbidden: requires one of ${roles.join(", ")} role`);
    }
  }),
}));

vi.mock("../../../../packages/api/src/admin/support/service", () => ({
  getSupportMetadata: getSupportMetadataMock,
  getSupportSummary: getSupportSummaryMock,
  getSupportTicket: getSupportTicketMock,
  listSupportTickets: listSupportTicketsMock,
  listSupportContacts: listSupportContactsMock,
}));

import {
  loadSupportHubReadModel,
  loadSupportContacts,
  loadSupportTicketIntake,
  loadSupportTicketDetail,
  loadSupportTicketList,
} from "../../../../packages/api/src/admin/support/loaders";

const authContext = {
  assignment: {
    assignmentId: "00000000-0000-4000-8000-000000000001",
    isTenantAdmin: false,
    membershipRole: "staff" as const,
    revision: "1",
    staffRole: "operations" as const,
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

const sessionClient = { from: vi.fn() };

const summary = {
  contacts: [{ id: "contact-1", name: "Maria Chen" }],
  generatedAt: "2026-05-01T00:00:00.000Z",
  knowledge: [],
  macros: [],
  queues: [{ id: "donor_care", label: "Donor Care" }],
  tickets: [{ id: "SUP-1", queueId: "donor_care" }],
};

describe("admin support server loaders", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    createClientMock.mockResolvedValue(sessionClient);
    getAuthContextMock.mockResolvedValue(authContext);
    getSupportMetadataMock.mockResolvedValue({ ...summary, tickets: [] });
    getSupportSummaryMock.mockResolvedValue(summary);
    getSupportTicketMock.mockResolvedValue({
      id: "SUP-1",
      queueId: "donor_care",
    });
    listSupportTicketsMock.mockResolvedValue([
      { id: "SUP-2", queueId: "donor_care", status: "open" },
    ]);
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
