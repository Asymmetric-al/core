#!/usr/bin/env node
import path from "node:path";

import { invokedDirectly } from "../lib/invoked-directly.mjs";
import {
  assertOnlyFixtureOrganization,
  classifyCandidate,
  dataProblems,
  inspectCandidate,
  readOrganizations,
  removeFixtureOrganization,
  scanCandidateData,
} from "./lib/bootstrap-data.mjs";
import {
  assertRehearsal,
  readArtifacts,
  readRehearsalRecord,
} from "./lib/bootstrap-evidence.mjs";
import { KNOWN_PROJECT_REFS } from "./lib/database-target.mjs";
import {
  PRODUCTION_CANDIDATE_PROJECT_REF,
  ReleaseStopError,
  readDatabaseCa,
} from "./lib/release-environment.mjs";
import {
  assertTarget,
  checkLedgers,
  cmsRolePasswords,
  gates,
  payloadMigrate,
  payloadMigrationUrl,
  pushSupabaseMigrations,
  readReleaseHealth,
  recordHeads,
  requirePsqlForHostedRelease,
  restoreHostedDefaultPrivileges,
  setCmsRolePasswords,
  withDatabaseCaFile,
} from "./release-database.mjs";
import { readFingerprint } from "./schema-fingerprint.mjs";

const repoRoot = path.resolve(import.meta.dirname, "..", "..");
const PREFIX = "RELEASE_BOOTSTRAP_";

const BOOTSTRAP_CMS_ROLES = Object.freeze({
  cms_owner: `${PREFIX}CMS_OWNER_PASSWORD`,
  cms_runtime: `${PREFIX}CMS_RUNTIME_PASSWORD`,
});

const BOOTSTRAP_POLICY = Object.freeze({
  markers: Object.freeze(["disposable"]),
  forbiddenRefs: Object.freeze(Object.values(KNOWN_PROJECT_REFS)),
  rebuild: "never",
});

function stop(message) {
  throw new ReleaseStopError(message);
}

function required(env, name) {
  const value = env[`${PREFIX}${name}`]?.trim();

  return value || stop(`${PREFIX}${name} is not set.`);
}

export function readBootstrapSettings(
  env,
  projectRef = PRODUCTION_CANDIDATE_PROJECT_REF,
) {
  if (projectRef === null) {
    stop(
      "The repository names no production candidate (PRODUCTION_CANDIDATE_PROJECT_REF), so no database step runs.",
    );
  }

  const foreign = Object.keys(env).filter(
    (name) => name.startsWith("RELEASE_") && !name.startsWith(PREFIX),
  );

  if (foreign.length > 0) {
    stop(
      `The bootstrap never runs with the release job's inputs (${foreign.sort().join(", ")}).`,
    );
  }

  const databaseUrl = required(env, "DATABASE_URL");

  const databaseCa = readDatabaseCa(required(env, "DATABASE_SSL_CA"), {
    name: `${PREFIX}DATABASE_SSL_CA`,
  });

  const passwords = cmsRolePasswords(env, BOOTSTRAP_CMS_ROLES);

  const settings = {
    environment: "production-bootstrap",
    policy: BOOTSTRAP_POLICY,
    projectRef,
    databaseUrl,
    databaseCa,
    allowLoopback: false,
  };

  assertTarget(settings);

  const owner = passwords.find(({ role }) => role === "cms_owner");

  return {
    ...settings,
    cmsOwnerDatabaseUrl: payloadMigrationUrl(databaseUrl, owner?.password),
  };
}

function candidateOperations({ settings, env, replayFingerprintFile, log }) {
  const { databaseUrl } = settings;

  return {
    inspect: () => inspectCandidate({ databaseUrl }),
    readTenants: () => readOrganizations({ databaseUrl }),
    restoreDefaults: () => restoreHostedDefaultPrivileges({ settings, log }),
    push: () => pushSupabaseMigrations({ settings }),
    removeFixture: () => removeFixtureOrganization({ databaseUrl }),
    scan: () => scanCandidateData({ databaseUrl }),
    rolePasswords: () =>
      setCmsRolePasswords({
        settings,
        env,
        roles: BOOTSTRAP_CMS_ROLES,
        log,
        next: "Wait two minutes before the next run; a password that then logs in is left alone.",
        nextUnchanged: "Fix what the refusal names before the next run.",
      }),
    payload: () => payloadMigrate({ settings }),
    ledgers: () => checkLedgers({ databaseUrl }),
    gates: () => gates({ settings, replayFingerprintFile, log }),
    recordHeads: () => recordHeads({ settings, together: true, log }),
    health: () => readReleaseHealth({ databaseUrl }),
  };
}

function assertNoData(scan, options) {
  const problems = dataProblems(scan, options);

  if (problems.length > 0) {
    stop(
      `The candidate holds data a production database must not start with: ${problems.join("; ")}.`,
    );
  }
}

function assertDisposable(health) {
  if (health?.environment !== "disposable") {
    stop(
      `The candidate must read disposable after its migrations; it reads ${health?.environment ?? "no marker"}.`,
    );
  }
}

function assertNotAhead({ checks }) {
  const ahead = checks.flatMap((check) => check.ahead);

  if (ahead.length > 0) {
    stop(
      `The candidate holds migrations this commit lacks: ${ahead.join(", ")}.`,
    );
  }
}

function requireCurrentLedgers(ledgers) {
  assertNotAhead(ledgers);
  const pending = ledgers.checks.flatMap((check) => check.pending);

  if (pending.length > 0) {
    stop(`Migrations are still pending: ${pending.join(", ")}.`);
  }
}

function buildCandidate({ deps, artifacts, pristine }) {
  if (pristine) {
    deps.restoreDefaults();
  }

  deps.push();
  assertDisposable(deps.health());
  deps.removeFixture();
  assertNoData(deps.scan());
  deps.rolePasswords();
  deps.payload();

  requireCurrentLedgers(deps.ledgers());
  assertNoData(deps.scan());
  deps.gates();
  deps.recordHeads();

  const health = deps.health();
  assertDisposable(health);

  if (
    health.heads.supabase !== artifacts.supabase.head ||
    health.heads.payload !== artifacts.payload.head
  ) {
    stop("The recorded heads are not those of the rehearsed artifacts.");
  }
}

export function prepareCandidate({
  mode,
  settings,
  confirmation,
  record,
  artifacts,
  replayDigest,
  deps,
  log = console.log,
}) {
  assertTarget(settings);

  if (confirmation !== `${mode} ${settings.projectRef}`) {
    stop(`Type "${mode} ${settings.projectRef}" to confirm.`);
  }

  assertRehearsal({ record, artifacts, replayDigest });

  const state = deps.inspect();
  const kind = classifyCandidate(state);

  if (kind === "closed") {
    stop(
      "The candidate has a recorded head, which closes the bootstrap for good. Nothing was changed.",
    );
  }

  const needed = kind === "pristine" ? "prepare" : "resume";

  if (mode !== needed) {
    stop(`The candidate is ${kind}; only ${needed} may run on it.`);
  }

  if (kind === "partial") {
    assertNotAhead(deps.ledgers());
    assertOnlyFixtureOrganization(deps.readTenants());
  }

  try {
    buildCandidate({ deps, artifacts, pristine: kind === "pristine" });
  } catch (error) {
    stop(
      `${error instanceof Error ? error.message : String(error)} The bootstrap stopped: nothing was reset, seeded or deployed, and the marker was not moved. Fix the cause, then run check; it names the step that may follow (prepare or resume). If it refuses the candidate, discard the project with the owner.`,
    );
  }

  log(
    `Candidate ${settings.projectRef} is prepared from ${artifacts.commit}: no organization, account or gift, both heads recorded, still marked disposable. The marker waits for the owner.`,
  );
}

export function checkCandidate({ deps, log = console.log }) {
  const kind = classifyCandidate(deps.inspect());

  if (kind === "partial") {
    assertNotAhead(deps.ledgers());
    assertOnlyFixtureOrganization(deps.readTenants());
  }

  if (kind === "closed") {
    const health = deps.health();
    assertDisposable(health);

    if (!health.heads.supabase || !health.heads.payload) {
      stop(
        "Only one of the two heads is recorded, so the candidate is not prepared and the bootstrap cannot resume it. Stop and consult the owner.",
      );
    }

    const ledgers = deps.ledgers();
    requireCurrentLedgers(ledgers);

    for (const ledger of ["supabase", "payload"]) {
      if (health.heads[ledger] !== [...ledgers.applied[ledger]].sort().at(-1)) {
        stop("The recorded heads differ from the applied migrations.");
      }
    }

    assertNoData(deps.scan(), { allowRecordedHeads: true });
  }

  const next = {
    pristine: "prepare may run",
    partial: "resume may run",
    closed: "it is prepared and holds no data",
  };

  log(`The candidate is ${kind}: ${next[kind]}.`);

  return kind;
}

const STEPS = Object.freeze(["artifacts", "check", "prepare", "resume"]);

export async function runBootstrapStep(step, env = process.env) {
  if (!STEPS.includes(step)) {
    stop(`Unknown step ${step}. Steps: ${STEPS.join(", ")}.`);
  }

  if (step === "artifacts") {
    console.log(JSON.stringify(readArtifacts({ root: repoRoot }), null, 2));

    return;
  }

  const unverified = readBootstrapSettings(env);
  const ca = withDatabaseCaFile(unverified);

  try {
    requirePsqlForHostedRelease();
    const { settings } = ca;
    const log = console.log;

    if (step === "check") {
      checkCandidate({
        deps: candidateOperations({ settings, env, log }),
        log,
      });

      return;
    }

    const replayFingerprintFile = required(env, "REPLAY_FINGERPRINT");

    prepareCandidate({
      mode: step,
      settings,
      confirmation: env[`${PREFIX}CONFIRMATION`],
      record: readRehearsalRecord(required(env, "REHEARSAL_RECORD")),
      artifacts: readArtifacts({ root: repoRoot }),
      replayDigest: readFingerprint(replayFingerprintFile).digest,
      deps: candidateOperations({ settings, env, replayFingerprintFile, log }),
      log,
    });
  } finally {
    ca.remove();
  }
}

if (invokedDirectly(import.meta.url)) {
  try {
    await runBootstrapStep(process.argv[2]);
  } catch (error) {
    console.error(`production-bootstrap: ${error.message}`);
    process.exitCode = 1;
  }
}
