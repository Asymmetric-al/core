import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { isDeepStrictEqual as same } from "node:util";

import { z } from "zod";

import { invokedDirectly } from "../lib/invoked-directly.mjs";
import { DEPENDENCY_FIELDS, parseBunLock } from "../verify/bun-lock-drift.mjs";
import { adminImportMapPath, repoRoot } from "./lib/paths.mjs";

const ADMIN = "apps/admin/package.json";
const RECORD = "docs/cms/payload-cohort-qualification.json";
const MIGRATIONS = path.join(repoRoot, "apps/admin/src/migrations");
const PACKAGE = /^(?:payload|@payloadcms\/[^/@]+)$/u;
const ALIAS = /^npm:(?:payload(?:@|$)|@payloadcms\/)/u;
const SELECTOR = /^(?:payload(?:@|$)|@payloadcms\/)/u;

const EXACT =
  /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-(?:beta|rc|canary)\.(?:0|[1-9]\d*))?$/u;

const pins = z.record(z.string(), z.string());
const published = pins.refine((values) => Object.keys(values).length > 0);
const object = z.record(z.string(), z.json());
const text = z.string().trim().min(1);

const manifest = z.object({
  dependencies: pins.optional(),
  devDependencies: pins.optional(),
  peerDependencies: pins.optional(),
  optionalDependencies: pins.optional(),
  overrides: object.optional(),
  resolutions: object.optional(),
  patchedDependencies: pins.optional(),
  engines: pins.optional(),
  packageManager: z.string().optional(),
});

const lockfile = z.object({
  workspaces: z.record(z.string(), manifest),
  packages: z.record(z.string(), z.tuple([z.string()], z.unknown())),
  patchedDependencies: pins.optional(),
  overrides: object.optional(),
});

const evidence = z.object({
  stage: z.literal("implementation-start"),
  residualRiskOwner: text,
  reviewDate: z.iso.date(),
  productionApproval: z.literal("open"),
  github: z.object({
    release: text,
    source: text,
    migrationGuide: text,
    commit: text,
  }),
  npm: z.object({
    version: text,
    integrity: pins,
    deprecated: z.literal(false),
    stableV4: z.boolean(),
    distTags: published,
    nodeEngines: published,
  }),
  qualification: z.object({
    version: text,
    passed: z.int().positive(),
    failed: z.literal(0),
    skipped: z.literal(0),
    typesSha256: text,
  }),
});

const patchReview = z.object({
  upstreamIssue: text,
  test: text,
  removeWhen: text,
});

const read = (file) => readFileSync(path.resolve(repoRoot, file), "utf-8");
const sha256 = (data) => createHash("sha256").update(data).digest("hex");
const readRecord = () => object.parse(JSON.parse(read(RECORD)));

export function payloadReviewMessage(record = readRecord()) {
  return `Implementation review by ${record.reviewDate}. Production approval remains open.`;
}

function postgresImage() {
  const job = read(".github/workflows/ci-integration.yml")
    .split(/^ {2}migrate-release:\s*$/mu)[1]
    ?.split(/^ {2}\S/mu)[0];

  const image = /^ {6}postgres:\s*\n\s*image:\s*["']?([^\s"']+)/mu;

  return job?.match(image)?.[1] ?? "";
}

function patchKey(file) {
  return path.basename(file, ".patch").replace(/%2f|\+/iu, "/");
}

export function readPayloadCohort() {
  const paths = ["*package.json", "*.patch"];
  const args = ["ls-files", "-coz", "--exclude-standard", "--", ...paths];
  const files = execFileSync("git", args, { cwd: repoRoot }).toString();
  const manifests = {};
  const patchFiles = {};

  for (const file of files.split("\0")) {
    if (!file || !existsSync(path.join(repoRoot, file))) {
      continue;
    }

    const name = path.basename(file);

    if (name === "package.json") {
      manifests[file] = JSON.parse(read(file));
    } else if (SELECTOR.test(patchKey(file))) {
      patchFiles[file] = sha256(read(file));
    }
  }

  const migrations = {};

  for (const file of readdirSync(MIGRATIONS).sort()) {
    if (/\.(?:ts|json)$/u.test(file)) {
      migrations[file] = sha256(read(path.join(MIGRATIONS, file)));
    }
  }

  const sources = z.record(z.string(), manifest).parse(manifests);
  const root = sources["package.json"];
  const admin = sources[ADMIN].dependencies;
  const map = existsSync(adminImportMapPath) ? read(adminImportMapPath) : "";

  return {
    manifests: sources,
    patchFiles: pins.parse(patchFiles),
    migrations: pins.parse(migrations),
    lock: lockfile.parse(parseBunLock(read("bun.lock"))),
    importMapSha256: map && sha256(map),
    runtime: {
      node: read(".node-version").trim(),
      nodeRange: root.engines.node,
      bun: read(".bun-version").trim(),
      packageManager: root.packageManager,
      next: admin.next,
      react: admin.react,
      reactDom: admin["react-dom"],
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

function override(values) {
  return Object.entries(values ?? {}).find(
    ([key, value]) =>
      key
        .match(/@[^/>]+\/[^/>]+|[^/>]+/gu)
        ?.some((part) => SELECTOR.test(part.trim())) ||
      (typeof value === "string" ? ALIAS.test(value) : override(value)),
  )?.[0];
}

function pinProblem({ manifests, lock }, version) {
  if (!EXACT.test(version)) {
    return `${ADMIN} payload uses ${version}, pin an exact public Payload version.`;
  }

  if (!version.startsWith("4.")) {
    return `${ADMIN} requires Payload major 4, replace ${version}.`;
  }

  const resolution = override(manifests["package.json"].resolutions);

  if (resolution) {
    return `Remove ${resolution} from the root package.json resolutions.`;
  }

  const sources = { ...manifests, ...lock.workspaces, "bun.lock": lock };

  for (const [file, source] of Object.entries(sources)) {
    const key = override(source.overrides);

    if (key) {
      return `${file} overrides ${key}, remove the Payload override.`;
    }

    for (const [name, spec] of dependencies(source)) {
      if (![ADMIN, "apps/admin"].includes(file) || ALIAS.test(spec)) {
        return `${file} declares ${name} at ${spec}, use only direct pins in ${ADMIN}.`;
      }

      if (!EXACT.test(spec)) {
        return `${file} ${name} uses ${spec}, pin ${version}.`;
      }

      if (spec !== version) {
        return `Payload is pinned to ${version} but ${name} resolves to ${spec} in ${file}, pin both to one version.`;
      }
    }
  }
}

function registrations(source) {
  const entries = Object.entries(source.patchedDependencies ?? {});

  return Object.fromEntries(entries.filter(([key]) => SELECTOR.test(key)));
}

function patchProblem({ lock, patchFiles, record }, files, version, names) {
  for (const [key, file] of Object.entries(files)) {
    if (!names.some((name) => key === `${name}@${version}`)) {
      return `Payload patch ${key} targets a different version, retarget it to a locked package.`;
    }

    if (!patchFiles[file] || patchKey(file) !== key) {
      return `Restore the patch file for ${key} or update its registration.`;
    }

    if (!patchReview.safeParse(record.patchReview?.[key]).success) {
      return `Payload is missing patch review for ${key}, record the issue, test and removal condition.`;
    }
  }

  for (const file of Object.keys(patchFiles)) {
    if (!Object.values(files).includes(file)) {
      return `Payload has an unregistered patch ${file}, register it or remove it.`;
    }
  }

  if (!same(files, registrations(lock))) {
    return "Payload patches differ in bun.lock, run bun install after registering the patches.";
  }

  if (
    Object.keys(record.patchReview ?? {}).length !== Object.keys(files).length
  ) {
    return "Match the review entries to the registered Payload patches.";
  }
}

const fromAdmin = createRequire(path.join(repoRoot, ADMIN));
const semver = fromAdmin("next/dist/compiled/semver");

function qualificationProblem({ record, runtime }, version, locked) {
  const review = evidence.safeParse(record);

  if (!review.success) {
    return `Complete the qualification evidence for ${review.error.issues[0].path.join(".")}.`;
  }

  const { npm, qualification } = review.data;

  if (npm.version !== version || qualification.version !== version) {
    return `Update npm evidence and repeat qualification for Payload ${version} before recording it.`;
  }

  if (npm.stableV4 && version.includes("-")) {
    return "Review npm.stableV4 and qualify a stable release before using this prerelease.";
  }

  const engines = { ...npm.nodeEngines, "package.json": runtime.nodeRange };

  for (const [name, range] of Object.entries(engines)) {
    if (!semver.satisfies(runtime.node, range)) {
      return `Node ${runtime.node} is outside ${name}'s range, set .node-version to match ${range}.`;
    }
  }

  for (const [slot, entry] of locked) {
    if (!entry[3] || npm.integrity[packageName(entry)] !== entry[3]) {
      return `bun.lock ${slot} integrity differs from npm, check the published tarball.`;
    }
  }
}

const packageName = ([id]) => id.slice(0, id.lastIndexOf("@"));

const labels = {
  importMapSha256: "import map",
  migrations: "CMS migrations",
  runtime: "runtime",
};

function qualificationNotice({ inputs }, snapshot) {
  if (!snapshot.runtime.postgres) {
    return "Restore the Postgres image in the migrate-release job before qualification.";
  }

  if (!snapshot.importMapSha256) {
    return "Run bun run cms:importmap to restore the import map before qualification.";
  }

  const changed = Object.entries(labels)
    .filter(([key]) => !same(inputs?.[key], snapshot[key]))
    .map(([, label]) => label);

  return changed.length
    ? `The ${new Intl.ListFormat("en").format(changed)} changed since qualification, so repeat it before the release freeze.`
    : "";
}

export function inspectPayloadCohort(repo, options = {}) {
  const { write, release } = options;
  const { manifests, lock, patchFiles, record, ...snapshot } = repo;
  const admin = manifests[ADMIN];
  const version = admin.dependencies?.payload;
  const files = registrations(manifests["package.json"]);

  const locked = Object.entries(lock.packages)
    .filter(([, entry]) => PACKAGE.test(packageName(entry)))
    .sort(([a], [b]) => a.localeCompare(b, "en"));

  const lockedPackages = locked.map(([, entry]) => packageName(entry)).sort();

  const directPackages = dependencies(admin)
    .map(([name]) => name)
    .sort();

  const patches = {};

  for (const [key, file] of Object.entries(files)) {
    patches[key] = { file, sha256: patchFiles[file] };
  }

  const cohort = {
    version,
    channel: version?.split("-")[1]?.split(".")[0] ?? "stable",
    directPackages,
    lockedPackages,
    lockSha256: sha256(JSON.stringify(locked)),
    patches,
  };

  const problems = [];

  const issue =
    pinProblem(repo, version) ??
    patchProblem(repo, files, version, lockedPackages);

  if (issue) {
    return { problems: [issue], record };
  }

  for (const [slot, [id]] of locked) {
    const spec = id.slice(id.lastIndexOf("@") + 1);

    if (spec !== version) {
      problems.push(
        `bun.lock ${slot} resolves to ${spec}, pin ${version} throughout.`,
      );
    }
  }

  for (const name of directPackages) {
    if (!lockedPackages.includes(name)) {
      problems.push(`bun.lock is missing ${name}, run bun install.`);
    }
  }

  const notice = qualificationNotice(record, snapshot);
  const incomplete = !snapshot.runtime.postgres || !snapshot.importMapSha256;

  if (release || write) {
    const reason = qualificationProblem(repo, version, locked);

    if (reason) {
      problems.push(reason);
    }

    if (notice && (release || incomplete)) {
      problems.push(notice);
    }
  }

  if (!write && !problems.length) {
    for (const [key, value] of Object.entries(cohort)) {
      if (!same(record.inputs?.[key], value)) {
        problems.push(
          `Payload ${key} changed, run node scripts/cms/payload-cohort.mjs --write after bun run cms:qualify passes.`,
        );
      }
    }
  }

  const inputs = { ...record.inputs, ...cohort, ...snapshot };
  const renew = write && problems.length === 0;

  return { problems, notice, record: renew ? { ...record, inputs } : record };
}

if (invokedDirectly(import.meta.url)) {
  const write = process.argv.includes("--write");
  const release = process.argv.includes("--release");
  const repo = readPayloadCohort();

  const options = { write, release };
  const { problems, notice, record } = inspectPayloadCohort(repo, options);

  if (problems.length) {
    console.error(problems.join("\n"));
    process.exitCode = 1;
  } else if (notice && !write) {
    console.log(notice);
  } else {
    if (write) {
      writeFileSync(
        path.join(repoRoot, RECORD),
        `${JSON.stringify(record, null, 2)}\n`,
      );
    }

    console.log(
      `Payload ${record.inputs.version} is pinned throughout. ${payloadReviewMessage(record)}`,
    );
  }
}
