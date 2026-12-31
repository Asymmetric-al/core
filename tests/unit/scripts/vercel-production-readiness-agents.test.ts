import { assert, describe, expect, it } from "vitest";

import {
  PROJECTS,
  summarizeProjectReadiness,
} from "../../../scripts/verify/vercel-production-readiness.mjs";

function inspect(app: string, envValues: Record<string, string>) {
  const project = PROJECTS.find((entry) => entry.key === app);
  assert.isDefined(project);

  return summarizeProjectReadiness({
    project,
    envKeys: undefined,
    envTypes: undefined,
    envValues,
    deployments: [],
    commit: "release",
    health: null,
    productionBranch: "production",
  });
}

describe("AL-2898: the sign-in address for programs in production", () => {
  const enabled = { AGENT_CONNECTIONS_ENABLED: "true" };
  const issuer = "AGENT_CONNECTIONS_ISSUER";

  it("requires the address only on the donor project with connections on", () => {
    expect(inspect("donor", enabled).missingEnv).toContain(issuer);

    for (const app of ["admin", "missionary"]) {
      expect(inspect(app, enabled).missingEnv).not.toContain(issuer);
    }

    for (const setting of ["", "false"]) {
      expect(
        inspect("donor", { AGENT_CONNECTIONS_ENABLED: setting }).missingEnv,
      ).not.toContain(issuer);
    }
  });

  it.each([
    "https://donor.asymmetric.al",
    "https://development-admin.asymmetric.al",
    "https://admin.asymmetric.al/sign-in",
    "https://admin.asymmetric.al/",
    " https://admin.asymmetric.al",
    "https://Admin.asymmetric.al",
    "http://admin.asymmetric.al",
    "https://admin.example.test",
  ])("rejects %s as the production issuer", (address) => {
    const { invalidEnv } = inspect("donor", { ...enabled, [issuer]: address });
    expect(invalidEnv).toContainEqual({
      key: issuer,
      reason:
        "must be exactly https://admin.asymmetric.al, with no slash or space at the end",
    });
  });

  it("accepts the production admin origin", () => {
    const { invalidEnv, missingEnv } = inspect("donor", {
      ...enabled,
      [issuer]: "https://admin.asymmetric.al",
    });

    expect(missingEnv).not.toContain(issuer);
    expect(invalidEnv).toEqual([]);
  });
});
