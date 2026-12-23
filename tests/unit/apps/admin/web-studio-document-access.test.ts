import { describe, expect, it } from "vitest";

import { canPublishDocument } from "../../../../apps/admin/src/cms-ui/web-studio/collections/shared/document-workspace/document-access";

const PUBLISHER = { canPublish: true };
const EDITOR = { canPublish: false };

describe("the publish right a Web Studio document shows (FR-89)", () => {
  it.each(["pages", "navigation"] as const)(
    "takes the answer heads gave for %s over the session's",
    (slug) => {
      expect(canPublishDocument(slug, true, EDITOR)).toBe(true);
      expect(canPublishDocument(slug, false, PUBLISHER)).toBe(false);
    },
  );

  it.each(["pages", "navigation"] as const)(
    "uses the session's right for %s until heads answers",
    (slug) => {
      expect(canPublishDocument(slug, undefined, PUBLISHER)).toBe(true);
      expect(canPublishDocument(slug, undefined, EDITOR)).toBe(false);
    },
  );

  it.each([
    { session: "signed out", user: null },
    { session: "not loaded", user: undefined },
    { session: "without the flag", user: {} },
    { session: "a list", user: [PUBLISHER] },
    { session: "a flag that is not true", user: { canPublish: "true" } },
  ])("withholds the right when the session is $session", ({ user }) => {
    expect(canPublishDocument("pages", undefined, user)).toBe(false);
  });

  it("never gives media the right, whatever heads and the session say", () => {
    expect(canPublishDocument("media", true, PUBLISHER)).toBe(false);
    expect(canPublishDocument("media", undefined, PUBLISHER)).toBe(false);
  });
});
