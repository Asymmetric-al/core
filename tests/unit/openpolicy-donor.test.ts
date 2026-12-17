import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { assert, describe, expect, it } from "vitest";

import donorPolicy from "../../apps/donor/openpolicy";
import {
  generateOpenPolicyArtifacts,
  validateOpenPolicyConfig,
} from "../../apps/donor/scripts/openpolicy";

describe("donor OpenPolicy scaffold", () => {
  it("passes structural validation without fatal errors", () => {
    const result = validateOpenPolicyConfig(donorPolicy);

    expect(result.errors).toHaveLength(0);
    expect(result.warnings).toHaveLength(0);
    expect(donorPolicy.company.contact).toBe("info@asymmetric.al");
    expect(donorPolicy.privacy?.effectiveDate).toBe("April 2, 2026");
    expect(donorPolicy.terms?.governingLaw.jurisdiction).toBe(
      "California, United States",
    );
  });

  it("generates markdown artifacts for all configured policy types", async () => {
    const outDir = await mkdtemp(path.join(tmpdir(), "openpolicy-donor-"));

    const generated = await generateOpenPolicyArtifacts({
      config: donorPolicy,
      formats: ["markdown"],
      outDir,
    });

    const names = generated.map((artifact) =>
      artifact.path.split(/[\\/]/).pop(),
    );

    expect(
      names.sort((left, right) => {
        if (left === right) {
          return 0;
        }

        if (left === undefined) {
          return 1;
        }

        if (right === undefined) {
          return -1;
        }

        return left < right ? -1 : 1;
      }),
    ).toEqual(["cookie-policy.md", "privacy-policy.md", "terms-of-service.md"]);

    const privacy = generated.find(
      (artifact) => artifact.policyType === "privacy",
    );

    assert.isDefined(privacy);
    const privacyMarkdown = await readFile(privacy.path, "utf-8");

    const terms = generated.find((artifact) => artifact.policyType === "terms");
    assert.isDefined(terms);
    const termsMarkdown = await readFile(terms.path, "utf-8");

    const cookie = generated.find(
      (artifact) => artifact.policyType === "cookie",
    );

    assert.isDefined(cookie);
    const cookieMarkdown = await readFile(cookie.path, "utf-8");

    expect(privacyMarkdown).toContain("Privacy Policy");
    expect(privacyMarkdown).toContain("April 2, 2026");
    expect(privacyMarkdown).toContain("info@asymmetric.al");
    expect(privacyMarkdown).toContain("Global Fellowship Inc.");
    expect(privacyMarkdown).not.toContain("Pending legal review");
    expect(privacyMarkdown).not.toContain("TODO:");
    expect(privacyMarkdown).toContain("Retained for 7 years.");
    expect(privacyMarkdown).toContain("Rolling overwrite within 35 days.");

    expect(termsMarkdown).toContain("April 2, 2026");
    expect(termsMarkdown).not.toContain("California..");

    expect(cookieMarkdown).toContain("April 2, 2026");
    expect(cookieMarkdown).toContain("**Email:** info@asymmetric.al");
    expect(cookieMarkdown).not.toContain("**Email: **");
  });
});
