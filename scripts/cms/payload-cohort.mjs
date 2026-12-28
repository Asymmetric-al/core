import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";

import { z } from "zod";

import { invokedDirectly } from "../lib/invoked-directly.mjs";
import { DEPENDENCY_FIELDS, parseBunLock } from "../verify/bun-lock-drift.mjs";
import { adminImportMapPath, repoRoot } from "./lib/paths.mjs";

const ADMIN = "apps/admin/package.json";
const RECORD = "docs/cms/payload-cohort-qualification.json";
const MIGRATIONS = "apps/admin/src/migrations";

const RENEW =
  "run node scripts/cms/payload-cohort.mjs --write after bun run cms:qualify passes";

const PACKAGE = /^(?:payload|@payloadcms\/[^/@]+)$/u;
const ALIAS = /^npm:(?:payload(?:@|$)|@payloadcms\/)/u;
const SELECTOR = /^(?:payload(?:@|$)|@payloadcms\/)/u;

const EXACT =
  /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-(?:beta|rc|canary)\.(?:0|[1-9]\d*))?$/u;

const pins = z.record(z.string(), z.string());

const manifest = z.object({
  dependencies: pins.optional(),
  devDependencies: pins.optional(),
  peerDependencies: pins.optional(),
  optionalDependencies: pins.optional(),
  overrides: z.record(z.string(), z.json()).optional(),
  patchedDependencies: pins.optional(),
  engines: pins.optional(),
  packageManager: z.string().optional(),
});

const text = z.string().trim().min(1);

const evidence = z.object({
  stage: z.literal("implementation-start"),
  checkedAt: z.iso.datetime({ offset: true }),
  decision: text,
  residualRiskOwner: text,
  reviewDate: z.iso.date(),
  reviewScope: text,
  productionApproval: z.literal("open"),
  releaseFreeze: text,
  open: text,
  requalifyWhen: text,
  npm: z.object({
    version: text,
    integrity: pins,
    publishedAt: pins,
    attestations: text,
    distTags: pins,
    nodeEngines: pins,
  }),
  github: z.object({
    commit: z.string().regex(/^[a-f0-9]{40}$/u),
    release: z.url(),
    source: z.url(),
    migrationGuide: z.url(),
  }),
  advisories: z.object({
    checked: z.iso.date(),
    disposition: z.literal("kept with the release"),
  }),
  qualification: z.object({
    date: z.iso.date(),
    passed: z.int().positive(),
    failed: z.literal(0),
    skipped: z.literal(0),
    typesSha256: z.hash("sha256"),
  }),
});

const patchReview = z.object({
  upstreamIssue: z.url(),
  test: text,
  removeWhen: text,
});

const read = (file) => readFileSync(path.resolve(repoRoot, file), "utf-8");
const sha256 = (data) => createHash("sha256").update(data).digest("hex");
const digest = (file) => sha256(readFileSync(path.resolve(repoRoot, file)));

function readRecord() {
  return z.record(z.string(), z.json()).parse(JSON.parse(read(RECORD)));
}

export function payloadReviewMessage(record = readRecord()) {
  const date = z.iso.date().parse(record.reviewDate);

  return `Implementation review by ${date}. Production approval remains open.`;
}

function postgresImage() {
  const image = execFileSync(
    "bun",
    [
      "--eval",
      'process.stdout.write(Bun.YAML.parse(await Bun.stdin.text()).jobs["migrate-release"].services.postgres.image)',
    ],
    {
      input: read(".github/workflows/ci-integration.yml"),
      encoding: "utf-8",
    },
  );

  return z.string().min(1).parse(image);
}

export function readPayloadCohort() {
  const files = execFileSync(
    "git",
    [
      "ls-files",
      "-z",
      "--cached",
      "--others",
      "--exclude-standard",
      "--",
      "*package.json",
      "*.patch",
    ],
    { cwd: repoRoot, encoding: "utf-8" },
  )
    .split("\0")
    .filter((file) => file && existsSync(path.join(repoRoot, file)));

  const manifests = Object.fromEntries(
    files
      .filter((file) => path.basename(file) === "package.json")
      .map((file) => [file, manifest.parse(JSON.parse(read(file)))]),
  );

  const patchFiles = Object.fromEntries(
    files
      .filter(
        (file) =>
          /\/(?:@payloadcms%2f|payload@)/iu.test(`/${file}`) &&
          file.endsWith(".patch"),
      )
      .map((file) => [file, digest(file)]),
  );

  const migrations = Object.fromEntries(
    readdirSync(path.join(repoRoot, MIGRATIONS))
      .sort()
      .filter((file) => /\.(?:ts|json)$/u.test(file))
      .map((file) => [file, digest(path.join(MIGRATIONS, file))]),
  );

  const lock = z
    .object({
      workspaces: z.record(z.string(), manifest),
      packages: z.record(z.string(), z.tuple([z.string()], z.unknown())),
      patchedDependencies: pins.optional(),
      overrides: manifest.shape.overrides,
    })
    .parse(parseBunLock(read("bun.lock")));

  const root = manifests["package.json"];
  const admin = manifests[ADMIN];

  return {
    manifests,
    lock,
    patchFiles,
    migrations,
    importMapSha256: digest(adminImportMapPath),
    runtime: {
      node: read(".node-version").trim(),
      nodeRange: root.engines.node,
      bun: read(".bun-version").trim(),
      packageManager: root.packageManager,
      next: admin.dependencies.next,
      react: admin.dependencies.react,
      reactDom: admin.dependencies["react-dom"],
      typescript: admin.devDependencies.typescript,
      postgres: postgresImage(),
    },
    record: readRecord(),
  };
}

function dependencies(source) {
  return DEPENDENCY_FIELDS.flatMap((field) =>
    Object.entries(source[field] ?? {}),
  ).filter(([name, spec]) => PACKAGE.test(name) || ALIAS.test(spec));
}

function payloadPatches(source) {
  return Object.entries(source.patchedDependencies ?? {}).filter(([key]) =>
    SELECTOR.test(key),
  );
}

function checkPin(place, spec, version, problems) {
  if (!EXACT.test(spec)) {
    problems.push(
      `${place} uses ${spec}, pin an exact public Payload version.`,
    );
  } else if (!spec.startsWith("4.")) {
    problems.push(`${place} requires Payload major 4, replace ${spec}.`);
  } else if (spec !== version) {
    problems.push(`${place} resolves to ${spec}, pin ${version} throughout.`);
  }
}

function checkOverrides(place, overrides, problems) {
  for (const [name, value] of Object.entries(overrides ?? {})) {
    if (SELECTOR.test(name) || ALIAS.test(value)) {
      problems.push(`${place} overrides ${name}, remove the Payload override.`);
    } else if (value && typeof value === "object") {
      checkOverrides(place, value, problems);
    }
  }
}

function checkManifests({ manifests, lock }, version, problems) {
  const sources = [
    ...Object.entries(manifests),
    ...Object.entries(lock.workspaces).map(([dir, source]) => [
      `bun.lock ${dir || "root"}`,
      source,
    ]),
  ];

  for (const [file, source] of sources) {
    checkOverrides(file, source.overrides, problems);

    for (const [name, spec] of dependencies(source)) {
      if (
        (file !== ADMIN && file !== "bun.lock apps/admin") ||
        ALIAS.test(spec)
      ) {
        problems.push(
          `${file} declares ${name} at ${spec}, use only direct pins in ${ADMIN}.`,
        );
      } else {
        checkPin(`${file} ${name}`, spec, version, problems);
      }
    }

    if (file !== "package.json" && payloadPatches(source).length) {
      problems.push(
        `${file} patches Payload, register the patch in the root manifest.`,
      );
    }
  }

  checkOverrides("bun.lock", lock.overrides, problems);

  const mirror = dependencies(lock.workspaces["apps/admin"] ?? {});

  if (
    !isDeepStrictEqual(mirror.sort(), dependencies(manifests[ADMIN]).sort())
  ) {
    problems.push(
      "bun.lock apps/admin differs from the manifest, run bun install to refresh the pins.",
    );
  }
}

function checkLocked(
  locked,
  { version, directPackages, lockedPackages },
  record,
  problems,
) {
  const npm = record.npm;

  for (const [slot, [id, , metadata, integrity]] of locked) {
    const name = id.slice(0, id.lastIndexOf("@"));
    checkPin(
      `bun.lock ${slot}`,
      id.slice(id.lastIndexOf("@") + 1),
      version,
      problems,
    );

    if (!integrity || npm?.integrity?.[name] !== integrity) {
      problems.push(
        `bun.lock ${slot} integrity differs from npm, check the published tarball.`,
      );
    }

    for (const [peer, spec] of dependencies(metadata ?? {})) {
      checkPin(`bun.lock ${slot} dependency ${peer}`, spec, version, problems);

      if (!lockedPackages.includes(peer)) {
        problems.push(
          `bun.lock is missing ${peer} for ${slot}, run bun install.`,
        );
      }
    }
  }

  for (const name of directPackages) {
    if (!lockedPackages.includes(name)) {
      problems.push(`bun.lock is missing ${name}, run bun install.`);
    }
  }

  for (const field of ["publishedAt", "integrity"]) {
    if (
      !isDeepStrictEqual(Object.keys(npm?.[field] ?? {}).sort(), lockedPackages)
    ) {
      problems.push(
        `The locked packages differ from npm ${field}, check the release evidence.`,
      );
    }
  }
}

function checkPatches(
  { lock, patchFiles, record },
  { version, patches, lockedPackages },
  problems,
) {
  const registered = Object.entries(patches);

  for (const [key, { file, sha256: hash }] of registered) {
    const name = key.slice(0, key.lastIndexOf("@"));

    if (key !== `${name}@${version}` || !lockedPackages.includes(name)) {
      problems.push(
        `Payload patch ${key} targets a different package or version, retarget it to the locked cohort.`,
      );
    }

    if (!hash || path.basename(file).replace(/%2f/iu, "/") !== `${key}.patch`) {
      problems.push(
        `Restore the patch file for ${key} or update its registration.`,
      );
    }

    if (!patchReview.safeParse(record.patchReview?.[key]).success) {
      problems.push(
        `Payload is missing patch review for ${key}, record the issue, test and removal condition.`,
      );
    }
  }

  for (const file of Object.keys(patchFiles)) {
    if (!registered.some(([, patch]) => patch.file === file)) {
      problems.push(
        `Payload has an unregistered patch ${file}, register it or remove it.`,
      );
    }
  }

  const files = registered.map(([key, patch]) => [key, patch.file]);

  if (
    !isDeepStrictEqual(
      Object.fromEntries(files),
      Object.fromEntries(payloadPatches(lock)),
    )
  ) {
    problems.push(
      "Payload patches differ in bun.lock, run bun install after registering the patches.",
    );
  }

  if (
    !isDeepStrictEqual(
      Object.keys(record.patchReview ?? {}).sort(),
      Object.keys(patches).sort(),
    )
  ) {
    problems.push(
      "Match the review entries to the registered Payload patches.",
    );
  }
}

export function inspectPayloadCohort(repo, { write = false } = {}) {
  const {
    manifests,
    lock,
    patchFiles,
    migrations,
    importMapSha256,
    runtime,
    record,
  } = repo;

  const problems = [];
  const admin = manifests[ADMIN];
  const version = admin.dependencies?.payload;

  if (version) {
    checkPin(`${ADMIN} payload`, version, version, problems);
  } else {
    problems.push(`Pin payload in ${ADMIN} dependencies.`);
  }

  if (problems.length) {
    return { problems, record };
  }

  const review = evidence.safeParse(record);

  if (!review.success) {
    for (const issue of review.error.issues) {
      problems.push(
        `Complete the implementation-start evidence for ${issue.path.join(".")} in ${RECORD}.`,
      );
    }
  } else if (review.data.npm.version !== version) {
    problems.push(
      `The npm evidence must match ${version}, repeat official discovery before updating the record.`,
    );
  }

  if (problems.length) {
    return { problems, record };
  }

  const direct = dependencies(admin);

  const locked = [];

  for (const slot of Object.keys(lock.packages).sort()) {
    const entry = lock.packages[slot];
    const [id, , metadata] = entry;

    if (PACKAGE.test(id.slice(0, id.lastIndexOf("@")))) {
      locked.push([slot, entry]);
    } else {
      for (const [name] of dependencies(metadata ?? {})) {
        problems.push(
          `bun.lock ${id} declares ${name}, keep Payload within the admin cohort.`,
        );
      }
    }
  }

  const patches = Object.fromEntries(
    payloadPatches(manifests["package.json"]).map(([key, file]) => [
      key,
      { file, sha256: patchFiles[file] },
    ]),
  );

  const inputs = {
    version,
    channel: version.split("-")[1]?.split(".")[0] ?? "stable",
    directPackages: direct.map(([name]) => name).sort(),
    lockedPackages: locked
      .map(([, [id]]) => id.slice(0, id.lastIndexOf("@")))
      .sort(),
    lockSha256: sha256(JSON.stringify(locked)),
    patches,
    runtime,
    importMapSha256,
    migrations,
  };

  checkManifests(repo, version, problems);
  checkLocked(locked, inputs, record, problems);
  checkPatches(repo, inputs, problems);

  if (!write && problems.length === 0) {
    for (const [key, value] of Object.entries(inputs)) {
      if (!isDeepStrictEqual(record.inputs?.[key], value)) {
        const generate =
          key === "importMapSha256" ? "run bun run cms:importmap, then " : "";

        problems.push(
          `To refresh the changed Payload ${key} in ${RECORD}, ${generate}${RENEW}.`,
        );
      }
    }
  }

  return { problems, record: { ...record, inputs } };
}

if (invokedDirectly(import.meta.url)) {
  const write = process.argv.includes("--write");

  const { problems, record } = inspectPayloadCohort(readPayloadCohort(), {
    write,
  });

  if (problems.length) {
    console.error(problems.join("\n"));
    process.exitCode = 1;
  } else {
    if (write) {
      writeFileSync(
        path.join(repoRoot, RECORD),
        `${JSON.stringify(record, null, 2)}\n`,
      );
    }

    console.log(
      `Payload ${record.inputs.version} matches the implementation-start record. ${payloadReviewMessage(record)}`,
    );
  }
}
