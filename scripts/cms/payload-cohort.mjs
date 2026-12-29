import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { isDeepStrictEqual as same } from "node:util";

import { z } from "zod";

import { invokedDirectly } from "../lib/invoked-directly.mjs";
import { DEPENDENCY_FIELDS, parseBunLock } from "../verify/bun-lock-drift.mjs";
import { adminImportMapPath, repoRoot } from "./lib/paths.mjs";

const ADMIN = "apps/admin/package.json";
const RECORD = "docs/cms/payload-cohort-qualification.json";
const MIGRATIONS = "apps/admin/src/migrations/";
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

const lockfile = manifest.extend({
  workspaces: z.record(z.string(), manifest),
  packages: z.record(z.string(), z.tuple([z.string()], z.unknown())),
});

const described = (...fields) =>
  z.object(Object.fromEntries(fields.map((field) => [field, text])));

const patchReview = described("upstreamIssue", "test", "removeWhen");

const evidenceFor = (version) =>
  z.object({
    stage: z.literal("implementation-start"),
    residualRiskOwner: text,
    reviewDate: z.iso.date(),
    productionApproval: z.literal("open"),
    github: described("commit", "release", "source", "migrationGuide"),
    npm: z.object({
      version: z.literal(version),
      integrity: pins,
      deprecated: z.literal(false),
      stableV4: version.includes("-") ? z.literal(false) : z.boolean(),
      distTags: published,
      nodeEngines: published,
    }),
    qualification: z.object({
      version: z.literal(version),
      passed: z.int().positive(),
      failed: z.literal(0),
      skipped: z.literal(0),
      typesSha256: text,
    }),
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

const patchKey = (file) =>
  path.basename(file, ".patch").replace(/%2f|\+/iu, "/");

export function readPayloadCohort() {
  const paths = ["*package.json", "*.patch", `${MIGRATIONS}*`];
  const args = ["ls-files", "-coz", "--exclude-standard", "--", ...paths];
  const files = execFileSync("git", args, { cwd: repoRoot }).toString();
  const manifests = {};
  const patches = {};
  const migrations = {};

  for (const file of files.split("\0")) {
    if (!file || !existsSync(path.join(repoRoot, file))) {
      continue;
    }

    if (path.basename(file) === "package.json") {
      manifests[file] = JSON.parse(read(file));
    } else if (file.startsWith(MIGRATIONS) && /\.(ts|json)$/u.test(file)) {
      migrations[path.basename(file)] = sha256(read(file));
    } else if (file.endsWith(".patch") && SELECTOR.test(patchKey(file))) {
      patches[file] = sha256(read(file));
    }
  }

  const sources = z.record(z.string(), manifest).parse(manifests);
  const root = sources["package.json"];
  const admin = sources[ADMIN].dependencies;
  const map = existsSync(adminImportMapPath) ? read(adminImportMapPath) : "";

  return {
    manifests: sources,
    patchFiles: pins.parse(patches),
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

function manifestProblem({ manifests, lock }, version) {
  if (!EXACT.test(version) || !version.startsWith("4.")) {
    return `${ADMIN} payload uses ${version} but Web Studio requires Payload major 4 pinned exactly.`;
  }

  const sources = { ...manifests, ...lock.workspaces, "bun.lock": lock };

  for (const [file, source] of Object.entries(sources)) {
    const key = override(source.overrides) ?? override(source.resolutions);

    if (key) {
      return `${file} overrides ${key}, so remove it from overrides or resolutions.`;
    }

    for (const [name, spec] of dependencies(source)) {
      if (![ADMIN, "apps/admin"].includes(file) || ALIAS.test(spec)) {
        return `${file} declares ${name} at ${spec}, use only direct pins in ${ADMIN}.`;
      }

      if (spec !== version) {
        return EXACT.test(spec)
          ? `Payload is pinned to ${version} but ${name} resolves to ${spec} in ${file}, so pin both to one version.`
          : `${file} ${name} uses ${spec}, pin ${version}.`;
      }
    }
  }
}

function registrations(source) {
  const entries = Object.entries(source.patchedDependencies ?? {});

  return Object.fromEntries(entries.filter(([key]) => SELECTOR.test(key)));
}

const fromAdmin = createRequire(path.join(repoRoot, ADMIN));
const semver = fromAdmin("next/dist/compiled/semver");

function qualificationProblem({ record, runtime }, version) {
  const review = evidenceFor(version).safeParse(record);

  if (!review.success) {
    const field = review.error.issues[0].path.join(".");

    return `Review ${field} and repeat qualification for Payload ${version}.`;
  }

  const { nodeEngines } = review.data.npm;
  const engines = { ...nodeEngines, "package.json": runtime.nodeRange };

  for (const [name, range] of Object.entries(engines)) {
    if (!semver.satisfies(runtime.node, range)) {
      return `Set .node-version to match ${name} because Node ${runtime.node} falls outside ${range}.`;
    }
  }
}

function qualificationNotice({ inputs }, today) {
  if (!today.runtime.postgres) {
    return "Restore the Postgres image in the migrate-release job before qualification.";
  }

  const changes = [
    inputs?.importMapSha256 !== today.importMapSha256 && "import map",
    !same(inputs?.migrations, today.migrations) && "CMS migrations",
    !same(inputs?.runtime, today.runtime) && "runtime",
  ].filter(Boolean);

  return changes.length
    ? `The ${new Intl.ListFormat("en").format(changes)} changed, so repeat qualification before the release freeze.`
    : "";
}

export function inspectPayloadCohort(repo, options = {}) {
  const { write, release } = options;
  const { manifests, lock, patchFiles, record, ...snapshot } = repo;
  const admin = manifests[ADMIN];
  const version = admin.dependencies?.payload;
  const reject = (reason) => ({ problems: [reason], notice: "", record });
  const issue = manifestProblem(repo, version);

  if (issue) {
    return reject(issue);
  }

  const locked = Object.entries(lock.packages)
    .filter(([, [id]]) => SELECTOR.test(id))
    .sort(([a], [b]) => a.localeCompare(b, "en"));

  const names = [];

  for (const [slot, entry] of locked) {
    const [id] = entry;
    const name = id.slice(0, id.lastIndexOf("@"));
    const spec = id.slice(name.length + 1);
    names.push(name);

    if (version !== spec) {
      return reject(`bun.lock ${slot} resolves to ${spec}, so pin ${version}.`);
    }

    if (slot !== name && !slot.endsWith(`/${name}`)) {
      return reject(`Remove the alias ${slot} for ${name} from bun.lock.`);
    }

    const hash = record.npm?.integrity?.[name];

    if ((release || write) && (!hash || hash !== entry[3])) {
      return reject(`Verify ${slot} integrity in bun.lock against npm.`);
    }
  }

  const direct = dependencies(admin).map(([name]) => name);
  const missing = direct.find((name) => !names.includes(name));

  if (missing) {
    return reject(`bun.lock is missing ${missing}, run bun install.`);
  }

  const files = registrations(manifests["package.json"]);
  const patches = {};

  for (const [key, file] of Object.entries(files)) {
    if (!names.some((name) => key === `${name}@${version}`)) {
      return reject(
        `Payload patch ${key} targets another version, so update it.`,
      );
    }

    if (!patchFiles[file] || patchKey(file) !== key) {
      return reject(`Restore or register the patch file for ${key}.`);
    }

    if (!patchReview.safeParse(record.patchReview?.[key]).success) {
      return reject(`Add the missing patch review for ${key}.`);
    }

    patches[key] = { file, sha256: patchFiles[file] };
  }

  if (!same(files, registrations(lock))) {
    return reject("Payload patches differ in bun.lock, so run bun install.");
  }

  if (Object.keys(patchFiles).length !== Object.keys(files).length) {
    return reject("Register or remove the unregistered patch for Payload.");
  }

  const cohort = {
    version,
    channel: version.split("-")[1]?.split(".")[0] ?? "stable",
    directPackages: direct.sort(),
    lockedPackages: names.sort(),
    lockSha256: sha256(JSON.stringify(locked)),
    patches,
  };

  const notice = qualificationNotice(record, snapshot);
  const ready = snapshot.runtime.postgres && snapshot.importMapSha256;

  const problems = [
    (release || write) && qualificationProblem(repo, version),
    (release || (write && !ready)) && notice,
  ].filter(Boolean);

  if (write && !problems.length) {
    const inputs = { ...record.inputs, ...cohort, ...snapshot };

    return { problems, notice: "", record: { ...record, inputs } };
  }

  for (const [key, value] of Object.entries(cohort)) {
    if (!same(record.inputs?.[key], value)) {
      problems.push(
        `Payload ${key} changed, so run node scripts/cms/payload-cohort.mjs --write after bun run cms:qualify passes.`,
      );
    }
  }

  return { problems, notice, record };
}

if (invokedDirectly(import.meta.url)) {
  const write = process.argv.includes("--write");
  const options = { write, release: process.argv.includes("--release") };
  const repo = readPayloadCohort();
  const { problems, notice, record } = inspectPayloadCohort(repo, options);

  if (problems.length) {
    console.error(problems.join("\n"));
    process.exitCode = 1;
  } else {
    if (write) {
      const content = JSON.stringify(record, null, 2);
      writeFileSync(path.join(repoRoot, RECORD), `${content}\n`);
    }

    const pin = `Payload ${record.inputs.version} is pinned throughout.`;
    console.log(notice || `${pin} ${payloadReviewMessage(record)}`);
  }
}
