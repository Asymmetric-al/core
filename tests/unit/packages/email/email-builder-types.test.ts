import { describe, expect, it } from "vitest";

import {
  EMPTY_REACT_EMAIL_DESIGN,
  isEmailBuilderKind,
  isReactEmailDesignJSON,
  normalizeEmailBuilderKind,
} from "../../../../packages/email/email-builder-types";

describe("@asym/email email builder types", () => {
  it("guards supported builder kinds", () => {
    expect(isEmailBuilderKind("react_email")).toBe(true);
    expect(isEmailBuilderKind("unlayer")).toBe(true);
    expect(isEmailBuilderKind("resend")).toBe(false);
  });

  it("normalizes unknown builder values to the requested fallback", () => {
    expect(normalizeEmailBuilderKind("react_email", "unlayer")).toBe(
      "react_email",
    );
    expect(normalizeEmailBuilderKind("unknown", "unlayer")).toBe("unlayer");
  });

  it("guards React Email editor JSON", () => {
    expect(isReactEmailDesignJSON(EMPTY_REACT_EMAIL_DESIGN)).toBe(true);
    expect(isReactEmailDesignJSON({ type: "paragraph" })).toBe(false);
    expect(isReactEmailDesignJSON(null)).toBe(false);
  });
});
