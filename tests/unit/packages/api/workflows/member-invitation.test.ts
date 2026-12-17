import { randomUUID } from "node:crypto";
import { assert, beforeEach, describe, expect, it, vi } from "vitest";
import { processMemberInvitation } from "../../../../../packages/api/src/workflows/functions/member-invitation";

const h = vi.hoisted(() => ({
  prepare: vi.fn(),
  record: vi.fn(),
  mint: vi.fn(),
  status: vi.fn(),
  profile: vi.fn(),
  sender: vi.fn(),
  mail: vi.fn(),
}));

vi.mock("../../../../../packages/api/src/identity/auth-mail-store", () => ({
  readInvitationDispatch: h.prepare,
  recordInvitationFailure: h.record,
  mintDispatchedInvitation: h.mint,
  invitationSubmissionStatus: h.status,
  invitationInviterProfile: h.profile,
}));

vi.mock("../../../../../packages/api/src/auth/invitation-link", () => ({
  readInvitationSender: h.sender,
  mailInvitationLink: h.mail,
}));

const event = {
  tenantId: randomUUID(),
  dispatchRequestId: randomUUID(),
  subject: { type: "membership_invitation", id: randomUUID() },
  workflowName: "membership/invitation.requested",
  schemaVersion: 1,
};

const eventId = `${event.workflowName}:${event.dispatchRequestId}`;

const issuer = randomUUID();
const profile = randomUUID();

describe("member invitation dispatch", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    h.mint.mockResolvedValue({
      outcome: "minted",
      inviter_user_id: issuer,
      email: "invited@example.test",
      surface: "staff",
      host: "staff.asymmetric.al",
      selector: "s".repeat(32),
      verifier: "v".repeat(43),
      expires_at: "2030-01-01T00:00:00Z",
    });
    h.prepare.mockResolvedValue({
      attempt: 1,
      stopped: false,
      inviterUserId: issuer,
    });
    h.profile.mockResolvedValue(profile);
    h.sender.mockResolvedValue({ fromName: "Tenant sender" });
    h.mail.mockResolvedValue("sent");
  });

  it("resolves the issuer's profile and submits under the original dispatch and mapped host", async () => {
    await expect(processMemberInvitation(event, eventId)).resolves.toBe("sent");
    expect(h.profile).toHaveBeenCalledWith(issuer);
    expect(h.mail).toHaveBeenCalledWith(
      expect.objectContaining({
        inviterId: profile,
        dispatch: { id: event.dispatchRequestId, host: "staff.asymmetric.al" },
      }),
    );
  });

  it("withholds mail when the minted issuer differs from the dispatch issuer", async () => {
    h.prepare.mockResolvedValue({
      attempt: 1,
      stopped: false,
      inviterUserId: randomUUID(),
    });
    await expect(processMemberInvitation(event, eventId)).resolves.toBe(
      "reissue_required",
    );
    expect(h.mail).not.toHaveBeenCalled();
  });

  it.each(["uncertain", "reissue_required", "sent"])(
    "reads only the original submission after mint: %s",
    async (status) => {
      h.mint.mockResolvedValue({ outcome: "already_minted" });
      h.status.mockResolvedValue(status);
      await expect(processMemberInvitation(event, eventId)).resolves.toBe(
        status,
      );
      expect(h.status).toHaveBeenCalledWith({
        tenantId: event.tenantId,
        id: event.dispatchRequestId,
        invitationId: event.subject.id,
      });
      expect(h.mail).not.toHaveBeenCalled();
    },
  );

  it("refuses an event with additional content before any database read", async () => {
    await expect(
      processMemberInvitation({ ...event, context: { extra: "value" } }, "bad"),
    ).rejects.toThrow("Invalid member invitation");
    expect(h.mint).not.toHaveBeenCalled();
  });

  it("ignores a stale or unrelated anchor", async () => {
    h.prepare.mockResolvedValue(null);
    h.mint.mockResolvedValue(null);
    await expect(processMemberInvitation(event, eventId)).resolves.toBe(
      "inactive",
    );
    expect(h.sender).not.toHaveBeenCalled();
  });

  it.each(["settings", "profile"])(
    "retries a transient %s failure before minting, then sends once",
    async (cause) => {
      if (cause === "settings") {
        h.sender.mockResolvedValueOnce("unavailable");
      } else {
        h.profile.mockRejectedValueOnce(new Error("temporarily unavailable"));
      }

      await expect(processMemberInvitation(event, eventId)).rejects.toThrow(
        cause === "settings"
          ? "Invitation sender settings are unavailable"
          : "temporarily unavailable",
      );
      expect(h.mint).not.toHaveBeenCalled();
      expect(h.mail).not.toHaveBeenCalled();
      await expect(processMemberInvitation(event, eventId)).resolves.toBe(
        "sent",
      );
      expect(h.mint).toHaveBeenCalledOnce();
      expect(h.mail).toHaveBeenCalledOnce();
      const lastSender = h.sender.mock.invocationCallOrder.at(-1);
      const lastProfile = h.profile.mock.invocationCallOrder.at(-1);
      const [mint] = h.mint.mock.invocationCallOrder;
      assert.isDefined(lastSender);
      assert.isDefined(lastProfile);
      assert.isDefined(mint);
      expect(lastSender).toBeLessThan(mint);
      expect(lastProfile).toBeLessThan(mint);
    },
  );

  it("does not send or record failure when the fenced mint refuses an inactive invitation after preparation", async () => {
    h.mint.mockResolvedValue(null);
    await expect(processMemberInvitation(event, eventId)).resolves.toBe(
      "inactive",
    );
    expect(h.mint).toHaveBeenCalledWith(
      expect.objectContaining({ id: event.dispatchRequestId }),
      1,
    );
    expect(h.record).not.toHaveBeenCalled();
    expect(h.mail).not.toHaveBeenCalled();
  });

  it("records reissue_required when a live unminted invitation is refused after a Core host remap", async () => {
    h.mint.mockResolvedValue({ outcome: "host_remapped" });
    await expect(processMemberInvitation(event, eventId)).resolves.toBe(
      "reissue_required",
    );
    expect(h.record).toHaveBeenCalledWith(
      expect.objectContaining({
        id: event.dispatchRequestId,
        tenantId: event.tenantId,
        invitationId: event.subject.id,
      }),
      "invitation_reissue_required",
    );
    expect(h.status).toHaveBeenCalledOnce();
    expect(h.mail).not.toHaveBeenCalled();
  });

  it("returns reissue_required without overwriting last_error_code when the dispatch was already stopped concurrently", async () => {
    h.mint.mockResolvedValue({ outcome: "stopped" });
    await expect(processMemberInvitation(event, eventId)).resolves.toBe(
      "reissue_required",
    );
    expect(h.record).not.toHaveBeenCalled();
    expect(h.mail).not.toHaveBeenCalled();
  });

  it("records a lost credential on a replay without a submission and never sends", async () => {
    h.mint.mockResolvedValue({ outcome: "already_minted" });
    h.status.mockResolvedValue(null);
    await expect(processMemberInvitation(event, eventId)).resolves.toBe(
      "reissue_required",
    );
    expect(h.record).toHaveBeenCalledWith(
      expect.objectContaining({ id: event.dispatchRequestId }),
      "invitation_reissue_required",
    );
    expect(h.mail).not.toHaveBeenCalled();
  });

  it.each([null, " "])(
    "delivers from the configured address with optional display name %j",
    async (fromName) => {
      h.sender.mockResolvedValue({
        fromEmail: "members@example.test",
        fromName,
      });
      await expect(processMemberInvitation(event, eventId)).resolves.toBe(
        "sent",
      );
      expect(h.mint).toHaveBeenCalledOnce();
      expect(h.mail).toHaveBeenCalledOnce();
    },
  );

  it("requires a ready tenant sender at delivery", async () => {
    h.sender.mockResolvedValue(null);
    await expect(processMemberInvitation(event, eventId)).resolves.toBe(
      "reissue_required",
    );
    expect(h.mail).not.toHaveBeenCalled();
    expect(h.mint).not.toHaveBeenCalled();
    expect(h.record).toHaveBeenCalledWith(
      expect.objectContaining({ id: event.dispatchRequestId }),
      "invitation_sender_unready",
    );
  });
});
