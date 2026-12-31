import { assert, describe, expect, it } from "vitest";

import {
  PROJECTS,
  crossProjectSwitchProblem,
  formatReadinessReport,
  readinessExitCode,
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

  it.each(["yes", "TRUE", "1"])(
    "rejects %s as the setting that opens connections, on every project",
    (setting) => {
      for (const { key } of PROJECTS) {
        const { invalidEnv } = inspect(key, {
          AGENT_CONNECTIONS_ENABLED: setting,
        });

        expect(invalidEnv, key).toEqual([
          {
            key: "AGENT_CONNECTIONS_ENABLED",
            reason: "must be true or false",
          },
        ]);
      }
    },
  );

  const together = (admin: string, donor: string) =>
    [
      inspect("admin", { AGENT_CONNECTIONS_ENABLED: admin }),
      inspect("donor", {
        AGENT_CONNECTIONS_ENABLED: donor,
        [issuer]: "https://admin.asymmetric.al",
      }),
      inspect("missionary", {}),
    ].map((report) => ({ ...report, ready: true }));

  it.each([
    ["true", "false", "admin on, donor off"],
    ["true", "", "admin on, donor off"],
    ["false", "true", "admin off, donor on"],
    ["", "true", "admin off, donor on"],
  ])(
    "stops when connections are %j on admin and %j on donor",
    (admin, donor, states) => {
      const reports = together(admin, donor);

      expect(crossProjectSwitchProblem(reports)).toBe(
        `AGENT_CONNECTIONS_ENABLED differs across projects: ${states}`,
      );
      expect(readinessExitCode(reports)).toBe(1);
      expect(formatReadinessReport({ commit: "release", reports })).toContain(
        states,
      );
    },
  );

  it.each([
    ["true", "true"],
    ["false", "false"],
    ["", "false"],
  ])(
    "goes on when connections are %j on admin and %j on donor",
    (admin, donor) => {
      const reports = together(admin, donor);

      expect(crossProjectSwitchProblem(reports)).toBeNull();
      expect(readinessExitCode(reports)).toBe(0);
    },
  );

  it.each([
    ["true", "[SENSITIVE]", "donor"],
    ["false", "", "donor"],
    ["[SENSITIVE]", "true", "admin"],
    ["[SENSITIVE]", "[SENSITIVE]", "admin and donor"],
  ])(
    "stops when it can't read whether connections are on (%j on admin, %j on donor)",
    (admin, donor, hidden) => {
      const reports = [
        { key: "admin", value: admin },
        { key: "donor", value: donor },
      ].map(({ key, value }) => {
        const project = PROJECTS.find((entry) => entry.key === key);
        assert.isDefined(project);

        const report = summarizeProjectReadiness({
          project,
          envKeys: undefined,
          envTypes: hidden.includes(key)
            ? { AGENT_CONNECTIONS_ENABLED: "sensitive" }
            : undefined,
          envValues: { AGENT_CONNECTIONS_ENABLED: value },
          deployments: [],
          commit: "release",
          health: null,
          productionBranch: "production",
        });

        expect(report.invalidEnv).toEqual([]);

        return { ...report, ready: true };
      });

      const problem = `AGENT_CONNECTIONS_ENABLED can't be read on ${hidden}; it is no secret, so save it as plain text`;

      expect(crossProjectSwitchProblem(reports)).toBe(problem);
      expect(readinessExitCode(reports)).toBe(1);
      expect(formatReadinessReport({ commit: "release", reports })).toContain(
        problem,
      );
    },
  );
});
