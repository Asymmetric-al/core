import { describe, expect, it } from "vitest";
import {
  macroActionSchema,
  saveMacroSchema,
  setConversationStatusSchema,
  snoozeConversationSchema,
} from "../../../../../../packages/api/src/admin/support-hub/schemas";

const conversationId = "test-conversation";
const snooze = { conversationId, status: "snoozed" };

describe("Support Hub snooze commands", () => {
  it.each([undefined, null, "infinity", "tomorrow", "2020-01-01T00:00:00Z"])(
    "rejects %s through both status and dedicated snooze commands",
    (snoozedUntil) => {
      expect(
        setConversationStatusSchema.safeParse({ ...snooze, snoozedUntil })
          .success,
      ).toBe(false);
      expect(
        snoozeConversationSchema.safeParse({ conversationId, snoozedUntil })
          .success,
      ).toBe(false);
    },
  );

  it("accepts a timed board move and a normal status change", () => {
    const snoozedUntil = new Date(Date.now() + 3_600_000).toISOString();

    expect(
      setConversationStatusSchema.parse({ ...snooze, snoozedUntil }),
    ).toEqual({ ...snooze, snoozedUntil });
    expect(
      snoozeConversationSchema.parse({ conversationId, snoozedUntil }),
    ).toEqual({ conversationId, snoozedUntil });
    expect(
      setConversationStatusSchema.safeParse({ conversationId, status: "open" })
        .success,
    ).toBe(true);
  });

  it("reads old macro outcomes but only saves snoozes with a duration", () => {
    const macro = { name: "Follow up", description: null, ownerAgentId: null };
    const untimed = { kind: "set_status", status: "snoozed" };

    expect(macroActionSchema.parse(untimed)).toEqual(untimed);
    expect(
      saveMacroSchema.safeParse({ ...macro, actions: [untimed] }).success,
    ).toBe(false);
    expect(
      saveMacroSchema.safeParse({
        ...macro,
        actions: [{ kind: "snooze", hours: 2 }],
      }).success,
    ).toBe(true);
  });
});
