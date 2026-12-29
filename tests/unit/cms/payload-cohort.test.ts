import { assert, describe, expect, it } from "vitest";
import { z } from "zod";

import {
  inspectPayloadCohort,
  readPayloadCohort,
} from "../../../scripts/cms/payload-cohort.mjs";

const actual = readPayloadCohort();
const repository = structuredClone(actual);
const admin = "apps/admin/package.json";
const root = "package.json";
const ui = "@payloadcms/ui";

function required<T>(value: T | undefined): T {
  assert.isDefined(value);

  return value;
}

const version = required(repository.manifests[admin]?.dependencies?.payload);

const otherVersion =
  version === "4.0.0-beta.8" ? "4.0.0-beta.7" : "4.0.0-beta.8";

function problemsWhenWriting(repo: typeof repository) {
  return inspectPayloadCohort(repo, { write: true }).problems.join("\n");
}

function fields(repo: typeof repository, key: string) {
  const values = z.record(z.string(), z.json()).parse(repo.record[key]);
  repo.record[key] = values;

  return values;
}

const inputs = fields(repository, "inputs");

repository.importMapSha256 = z.string().parse(inputs.importMapSha256);

repository.migrations = z
  .record(z.string(), z.string())
  .parse(inputs.migrations);

Object.assign(repository.runtime, inputs.runtime);

describe("Payload at implementation start", () => {
  it("keeps the repository and the reviewed record in step", () => {
    const { problems, notice } = inspectPayloadCohort(actual);

    if (notice) {
      console.warn(notice);
    }

    expect(problems, problems.join("\n")).toEqual([]);
  });

  it.each(["^4.0.0", "~4.0.0", "beta", "latest", "*", "4.0.0-internal.abc"])(
    "refuses %s even while renewing the record",
    (spec) => {
      const repo = structuredClone(repository);
      required(repo.manifests[admin]?.dependencies)[ui] = spec;
      expect(problemsWhenWriting(repo)).toContain(`${ui} uses ${spec}`);
    },
  );

  it.each(["3.97.0", "5.0.0"])("refuses major changes to %s", (spec) => {
    const repo = structuredClone(repository);
    required(repo.manifests[admin]?.dependencies).payload = spec;
    expect(problemsWhenWriting(repo)).toContain("requires Payload major 4");
  });

  it("names the direct package on a different version", () => {
    const repo = structuredClone(repository);
    required(repo.manifests[admin]?.dependencies)[ui] = otherVersion;
    expect(problemsWhenWriting(repo)).toContain(
      `${ui} resolves to ${otherVersion}`,
    );
  });

  it("gives one correction when payload itself moves to a tag", () => {
    const repo = structuredClone(repository);
    required(repo.manifests[admin]?.dependencies).payload = "latest";
    expect(inspectPayloadCohort(repo).problems).toEqual([
      expect.stringContaining("payload uses latest"),
    ]);
  });

  it("names both versions first when only payload changes", () => {
    const repo = structuredClone(repository);
    required(repo.manifests[admin]?.dependencies).payload = otherVersion;
    const { problems } = inspectPayloadCohort(repo);
    expect(problems[0]).toContain(version);
    expect(problems[0]).toContain(otherVersion);
    expect(problems).toHaveLength(1);
  });

  it("allows an unrelated package with an optional Payload peer", () => {
    const repo = structuredClone(repository);

    repo.lock.packages.extra = [
      "extra@1.0.0",
      "",
      { peerDependencies: { payload: ">=3" }, optionalPeers: ["payload"] },
    ];

    expect(inspectPayloadCohort(repo).problems).toEqual([]);
    expect(problemsWhenWriting(repo)).toBe("");
  });

  it("requires the documented owner to remain accountable", () => {
    const repo = structuredClone(repository);
    repo.record.residualRiskOwner = "";
    expect(problemsWhenWriting(repo)).toContain("residualRiskOwner");
  });

  it("checks even a second nested lock resolution", () => {
    const repo = structuredClone(repository);
    repo.lock.packages["extra/payload"] = [`payload@${otherVersion}`];
    expect(problemsWhenWriting(repo)).toContain(
      `extra/payload resolves to ${otherVersion}`,
    );
  });

  it("leaves a missing workspace mirror to the lockfile drift check", () => {
    const repo = structuredClone(repository);
    Reflect.deleteProperty(repo.lock.workspaces, "apps/admin");
    expect(problemsWhenWriting(repo)).toBe("");
  });

  it("requires every direct package to resolve in the lockfile", () => {
    const repo = structuredClone(repository);
    Reflect.deleteProperty(repo.lock.packages, ui);
    expect(problemsWhenWriting(repo)).toContain(`missing ${ui}`);
  });

  it.each(["apps/donor/package.json", "packages/example/package.json", root])(
    "keeps Payload dependencies out of %s",
    (file) => {
      const repo = structuredClone(repository);
      repo.manifests[file] = {
        ...repo.manifests[file],
        optionalDependencies: { [ui]: version },
      };
      expect(problemsWhenWriting(repo)).toContain(`${file} declares ${ui}`);
    },
  );

  it("refuses npm aliases outside admin", () => {
    const repo = structuredClone(repository);
    repo.manifests["packages/example/package.json"] = {
      dependencies: { cms: `npm:payload@${version}` },
    };
    expect(problemsWhenWriting(repo)).toContain("npm:payload");
  });

  it("refuses a package alias in a nested lock entry", () => {
    const repo = structuredClone(repository);
    repo.lock.packages["parent/alias"] = required(repo.lock.packages.payload);
    expect(problemsWhenWriting(repo)).toContain("parent/alias");
  });

  it("refuses a tag in a locked workspace", () => {
    const repo = structuredClone(repository);
    required(repo.lock.workspaces["apps/admin"]?.dependencies).payload = "beta";
    expect(problemsWhenWriting(repo)).toContain("payload uses beta");
  });

  it("requires the recorded pin to match the manifest", () => {
    const repo = structuredClone(repository);
    fields(repo, "inputs").version = otherVersion;
    expect(inspectPayloadCohort(repo).problems).toEqual([
      expect.stringContaining("version"),
    ]);
  });

  it("refuses an override even for the exact version", () => {
    const repo = structuredClone(repository);
    required(repo.manifests[root]?.overrides)[ui] = version;
    expect(problemsWhenWriting(repo)).toContain(`overrides ${ui}`);
  });

  it.each([
    "payload",
    "payload@4",
    "foo/payload",
    "foo>payload",
    "foo>@payloadcms/ui",
    "@scope/foo/payload",
    "foo/@payloadcms/ui@4",
    "foo@2/payload",
  ])("refuses a package override via %s", (selector) => {
    const repo = structuredClone(repository);
    required(repo.manifests[root]?.overrides)[selector] = version;
    expect(inspectPayloadCohort(repo).problems).toEqual([
      expect.stringContaining(`overrides ${selector}`),
    ]);
    expect(problemsWhenWriting(repo)).toContain(selector);
  });

  it("refuses a resolution in the root manifest before install", () => {
    const repo = structuredClone(repository);
    required(repo.manifests[root]).resolutions = { payload: version };
    expect(inspectPayloadCohort(repo).problems).toEqual([
      expect.stringContaining("resolutions"),
    ]);
    expect(problemsWhenWriting(repo)).toContain("payload");
  });

  it("refuses a nested override", () => {
    const repo = structuredClone(repository);
    required(repo.manifests[root]?.overrides).parent = {
      child: { payload: version },
    };

    expect(problemsWhenWriting(repo)).toContain("overrides parent");
  });

  it.each(["@foo/payload", "payload-tools", "foo>@foo/payload"])(
    "leaves the unrelated override %s alone",
    (selector) => {
      const repo = structuredClone(repository);
      required(repo.manifests[root]?.overrides)[selector] = version;
      expect(inspectPayloadCohort(repo).problems).toEqual([]);
    },
  );

  it("rejects a patch for a different version", () => {
    const repo = structuredClone(repository);
    required(repo.manifests[root]?.patchedDependencies)[
      `payload@${otherVersion}`
    ] = "other.patch";
    expect(problemsWhenWriting(repo)).toContain(
      `patch payload@${otherVersion} targets`,
    );
  });

  it("requires a review for every registered patch", () => {
    const repo = structuredClone(repository);
    repo.record.patchReview = {};
    expect(problemsWhenWriting(repo)).toContain("missing patch review");
  });

  it("refuses a patch missing from the lockfile", () => {
    const repo = structuredClone(repository);
    repo.lock.patchedDependencies = {};
    expect(problemsWhenWriting(repo)).toContain("patches differ in bun.lock");
  });

  it("leaves peer ranges alone when the resolved versions match", () => {
    const repo = structuredClone(repository);
    required(repo.lock.packages[ui])[2] = {
      peerDependencies: { payload: "^4.0.0" },
    };
    expect(problemsWhenWriting(repo)).toBe("");
  });

  it("reads patch registrations only at the root", () => {
    const repo = structuredClone(repository);
    required(repo.manifests[admin]).patchedDependencies = {
      payload: "ignored",
    };
    expect(problemsWhenWriting(repo)).toBe("");
  });

  it("accepts source references without interpreting addresses", () => {
    const repo = structuredClone(repository);
    fields(repo, "github").source = "tagged source";
    expect(problemsWhenWriting(repo)).toBe("");
  });

  it("requires every Payload patch file to be registered", () => {
    const repo = structuredClone(repository);
    repo.patchFiles[`patches/payload@${version}.patch`] = "extra";
    expect(problemsWhenWriting(repo)).toContain("unregistered patch");
  });

  it.each(["%2F", "%2f", "+"])(
    "recognizes %s in a scoped patch name",
    (separator) => {
      const repo = structuredClone(repository);
      const key = `@payloadcms/drizzle@${version}`;
      const file = `patches/@payloadcms${separator}drizzle@${version}.patch`;
      repo.patchFiles = { [file]: "digest" };
      required(repo.manifests[root]?.patchedDependencies)[key] = file;
      required(repo.lock.patchedDependencies)[key] = file;
      expect(problemsWhenWriting(repo)).toBe("");
    },
  );

  it("checks the registry integrity before refreshing lock evidence", () => {
    const repo = structuredClone(repository);
    required(repo.lock.packages[ui])[3] = "changed";
    expect(problemsWhenWriting(repo)).toContain(`${ui} integrity`);
  });

  it("refuses to grant production approval and leaves review dates to the owner", () => {
    const repo = structuredClone(repository);
    repo.record.reviewDate = "2000-01-01";
    expect(inspectPayloadCohort(repo).problems).toEqual([]);
    repo.record.productionApproval = "approved";
    expect(problemsWhenWriting(repo)).toContain("productionApproval");
  });
});

describe("qualification evidence", () => {
  it.each<[string, boolean | Record<string, string>]>([
    ["deprecated", true],
    ["stableV4", true],
    ["distTags", {}],
    ["nodeEngines", {}],
  ])("refuses inconsistent npm.%s", (key, value) => {
    const repo = structuredClone(repository);
    fields(repo, "npm")[key] = value;
    expect(inspectPayloadCohort(repo).problems).toEqual([]);
    expect(problemsWhenWriting(repo)).toContain(key);
    expect(inspectPayloadCohort(repo, { release: true }).problems).toEqual([
      expect.stringContaining(key),
    ]);
  });

  it("compares Node against every published range including disjunctions", () => {
    const repo = structuredClone(repository);
    const npm = fields(repo, "npm");
    npm.nodeEngines = { payload: ">=20", [ui]: "^24.22.3 || >=26.13.1" };
    repo.runtime.nodeRange = ">=20";
    repo.runtime.node = "26.13.0";
    expect(inspectPayloadCohort(repo).problems).toEqual([]);
    expect(problemsWhenWriting(repo)).toContain(ui);
    expect(
      inspectPayloadCohort(repo, { release: true }).problems.join(" "),
    ).toContain(ui);
    repo.runtime.node = "26.13.1";
    expect(problemsWhenWriting(repo)).toBe("");
  });

  it("keeps the repository Node requirement even where the packages allow more", () => {
    const repo = structuredClone(repository);
    repo.runtime.nodeRange = ">=24.22.3 <25";
    repo.runtime.node = "26.13.1";
    expect(problemsWhenWriting(repo)).toContain("package.json");
  });
});

describe("renewing only local evidence", () => {
  it("ignores unrelated lock changes", () => {
    const repo = structuredClone(repository);
    repo.lock.packages.unrelated = ["unrelated@1.0.0"];
    expect(inspectPayloadCohort(repo).problems).toEqual([]);
  });

  it("counts metadata changes in Payload's own lock entries", () => {
    const repo = structuredClone(repository);
    required(repo.lock.packages[ui])[2] = {};
    expect(inspectPayloadCohort(repo).problems).toEqual([
      expect.stringContaining("lockSha256"),
    ]);
  });

  it("ignores and preserves additional input fields on renewal", () => {
    const repo = structuredClone(repository);
    fields(repo, "inputs").extra = "preserve";
    expect(inspectPayloadCohort(repo, { release: true }).problems).toEqual([]);
    const renewed = inspectPayloadCohort(repo, { write: true });
    expect(renewed.record).toMatchObject({ inputs: { extra: "preserve" } });
  });

  it("preserves reviewed evidence when refreshing the map", () => {
    const repo = { ...repository, importMapSha256: "changed" };
    const renewed = inspectPayloadCohort(repo, { write: true });

    const record = z.record(z.string(), z.json()).parse(renewed.record);
    expect(renewed.problems).toEqual([]);
    expect(record.patchReview).toEqual(repository.record.patchReview);
    expect(record.npm).toEqual(repository.record.npm);
    expect(record.qualification).toEqual(repository.record.qualification);
    expect(record.advisories).toEqual(repository.record.advisories);
    expect(
      inspectPayloadCohort({ ...repo, record }, { release: true }).problems,
    ).toEqual([]);
  });

  it.each(["import map", "runtime", "CMS migrations"])(
    "reports changed %s and blocks only the release",
    (change) => {
      const repo = structuredClone(repository);

      if (change === "runtime") {
        repo.runtime.next = "0.0.1";
      } else if (change === "import map") {
        repo.importMapSha256 = "changed";
      } else {
        repo.migrations["new.ts"] = "digest";
      }

      const { problems, notice } = inspectPayloadCohort(repo);
      expect(problems).toEqual([]);
      expect(notice).toContain(change);
      expect(notice).toContain("release freeze");
      expect(inspectPayloadCohort(repo, { release: true }).problems).toEqual([
        notice,
      ]);
    },
  );

  it("keeps TypeScript out of the qualification runtime", () => {
    expect(actual.runtime).not.toHaveProperty("typescript");
    expect(inputs.runtime).not.toHaveProperty("typescript");
  });

  it("reports a missing CI image without accepting it for qualification", () => {
    const repo = structuredClone(repository);
    repo.runtime.postgres = "";
    expect(inspectPayloadCohort(repo).problems).toEqual([]);
    expect(inspectPayloadCohort(repo).notice).toContain("Postgres image");
    expect(problemsWhenWriting(repo)).toContain("Postgres image");
  });

  it("never renews a qualification that ran on another version", () => {
    const repo = structuredClone(repository);
    fields(repo, "qualification").version = otherVersion;
    expect(problemsWhenWriting(repo)).toContain("qualification");
    expect(problemsWhenWriting(repo)).toContain(version);
  });

  it("reports an edited patch", () => {
    const repo = structuredClone(repository);

    for (const file of Object.keys(repo.patchFiles)) {
      repo.patchFiles[file] = "changed";
    }

    expect(inspectPayloadCohort(repo).problems).toEqual([
      expect.stringContaining("patches"),
    ]);
  });
});
