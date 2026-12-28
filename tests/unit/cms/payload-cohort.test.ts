import { assert, describe, expect, it } from "vitest";
import { z } from "zod";

import {
  inspectPayloadCohort,
  readPayloadCohort,
} from "../../../scripts/cms/payload-cohort.mjs";

const repository = readPayloadCohort();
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

describe("Payload at implementation start", () => {
  it("keeps the repository and the reviewed record in step", () => {
    const { problems } = inspectPayloadCohort(repository);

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

  it("keeps a second workspace from acquiring Payload through a locked package", () => {
    const repo = structuredClone(repository);

    repo.lock.packages.extra = [
      "extra@1.0.0",
      "",
      { dependencies: { payload: version } },
    ];

    expect(problemsWhenWriting(repo)).toContain("extra@1.0.0 declares payload");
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

  it("refuses a tag in a locked workspace", () => {
    const repo = structuredClone(repository);
    required(repo.lock.workspaces["apps/admin"]?.dependencies).payload = "beta";
    expect(problemsWhenWriting(repo)).toContain("bun.lock apps/admin");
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

  it("refuses an override even for the exact version", () => {
    const repo = structuredClone(repository);
    required(repo.manifests[root]?.overrides)[ui] = version;
    expect(problemsWhenWriting(repo)).toContain(`overrides ${ui}`);
  });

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

  it("refuses a range in a first-party peer", () => {
    const repo = structuredClone(repository);
    required(repo.lock.packages[ui])[2] = {
      peerDependencies: { payload: "^4.0.0" },
    };
    expect(problemsWhenWriting(repo)).toContain(
      "dependency payload uses ^4.0.0",
    );
  });

  it("requires every Payload patch file to be registered", () => {
    const repo = structuredClone(repository);
    repo.patchFiles[`patches/payload@${version}.patch`] = "extra";
    expect(problemsWhenWriting(repo)).toContain("unregistered patch");
  });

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

  it("explains how to regenerate the map and preserves reviewed evidence", () => {
    const repo = { ...repository, importMapSha256: "changed" };
    const { problems } = inspectPayloadCohort(repo);

    expect(problems).toEqual([
      expect.stringMatching(/cms:importmap.*--write.*cms:qualify/),
    ]);

    const renewed = inspectPayloadCohort(repo, { write: true });

    const record = z.record(z.string(), z.json()).parse(renewed.record);
    expect(renewed.problems).toEqual([]);
    expect(record.patchReview).toEqual(repository.record.patchReview);
    expect(record.npm).toEqual(repository.record.npm);
    expect(record.qualification).toEqual(repository.record.qualification);
    expect(inspectPayloadCohort({ ...repo, record }).problems).toEqual([]);
  });

  it("reports a change to the runtime", () => {
    const repo = structuredClone(repository);
    repo.runtime.next = "0.0.1";
    expect(inspectPayloadCohort(repo).problems).toEqual([
      expect.stringContaining("runtime"),
    ]);
  });

  it("reports new migrations", () => {
    const repo = structuredClone(repository);
    repo.migrations["new.ts"] = "digest";
    expect(inspectPayloadCohort(repo).problems).toEqual([
      expect.stringContaining("migrations"),
    ]);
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
