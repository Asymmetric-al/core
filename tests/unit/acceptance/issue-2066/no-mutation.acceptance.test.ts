/**
 * Acceptance tests for GitHub issue #2066 — command-layer no-mutation (DC7).
 * Spec (rev 2, Blake-approved): {@link https://github.com/Asymmetric-al/core/issues/2066#issuecomment-6306182304}
 *
 * Throwing spies guard the DB write methods (insert/update/upsert/delete/rpc),
 * storage write methods (upload/remove/move and bucket writes), file writes
 * outside the injected store, and configuration (process.env) writes. A full
 * assess run and a full `--verify` run must complete without invoking any.
 *
 * Owned by Acceptance. Implementers must not edit this file to satisfy their PR.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import {
  LOCAL_TARGET_ENV,
  buildCleanProof,
  loadCommand,
  runCommand,
  serializeProof,
  serverResolvedLocalIdentity,
  cleanupWrittenProofFiles,
  writeTempProofFile,
} from "./command-harness";
import { InMemoryDocumentCutoverProofStore } from "../../../../packages/api/src/document-cutover";
import {
  DocumentEnvironmentFixture,
  buildFixtureDetectors,
} from "../../packages/api/document-cutover-test-fixture";

interface MutationGuard {
  armed: boolean;
  calls: string[];
  clientsCreated: number;
  pgConnections: number;
  migrationsVersion: string | null;
}

const guard = vi.hoisted((): MutationGuard => ({
  armed: false,
  calls: [],
  clientsCreated: 0,
  pgConnections: 0,
  migrationsVersion: null,
}));

const FS_WRITE_METHODS = vi.hoisted(() => [
  "writeFile",
  "writeFileSync",
  "appendFile",
  "appendFileSync",
  "mkdir",
  "mkdirSync",
  "mkdtemp",
  "mkdtempSync",
  "rm",
  "rmSync",
  "rmdir",
  "rmdirSync",
  "unlink",
  "unlinkSync",
  "rename",
  "renameSync",
  "copyFile",
  "copyFileSync",
  "cp",
  "cpSync",
  "truncate",
  "truncateSync",
  "symlink",
  "symlinkSync",
  "link",
  "linkSync",
  "chmod",
  "chmodSync",
  "createWriteStream",
]);

function guardedModule(
  actual: typeof import("node:fs") | typeof import("node:fs/promises"),
  label: string,
) {
  const wrapped = { ...actual };

  for (const name of FS_WRITE_METHODS) {
    const original = z
      .function({ input: z.array(z.unknown()), output: z.unknown() })
      .safeParse(Object.getOwnPropertyDescriptor(wrapped, name)?.value);

    if (!original.success) {
      continue;
    }

    const invoke = original.data;

    Object.defineProperty(wrapped, name, {
      value: (...args: unknown[]) => {
        if (guard.armed) {
          guard.calls.push(`${label}.${name}`);
          throw new Error(`#2066 DC7 forbidden write: ${label}.${name}`);
        }

        return invoke(...args);
      },
    });
  }

  return { ...wrapped, default: wrapped };
}

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: DC7 must catch synchronous and callback file mutations even when the command catches the error. The injected proof store cannot observe direct node:fs writes.
vi.mock("node:fs", async (importOriginal) =>
  guardedModule(await importOriginal<typeof import("node:fs")>(), "fs"),
);

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: DC7 must catch direct promise-based file mutations before they touch disk. Guarding node:fs exports does not intercept imports from node:fs/promises.
vi.mock("node:fs/promises", async (importOriginal) =>
  guardedModule(
    await importOriginal<typeof import("node:fs/promises")>(),
    "fs/promises",
  ),
);

/**
 * Permissive fake Supabase client (./migrations-read-mock.ts): every read chain
 * resolves to an empty, successful result, except a migrations-table read,
 * which reports `guard.migrationsVersion` when a test sets it; every write
 * method (including `rpc`) is a throwing spy recorded in `guard.calls`.
 */
// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: DC7 must record client creation and reject storage and database writes before transport. A real Supabase client cannot intercept its own mutations.
vi.mock("@supabase/supabase-js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@supabase/supabase-js")>();
  const { readOnlySupabaseClient } = await import("./migrations-read-mock");

  return {
    ...actual,
    createClient: (..._args: unknown[]) => {
      guard.clientsCreated += 1;

      return readOnlySupabaseClient({
        migrationsVersion: () => guard.migrationsVersion,
        onWrite: (call) => {
          guard.calls.push(`supabase:${call}`);
        },
        writeErrorPrefix: "#2066 DC7 forbidden write",
      });
    },
  };
});

/**
 * #2067 addendum 4: the gate reads over a `pg` connection as
 * document_cutover_reader. Fake target (../issue-2067/fake-postgres.ts):
 * identity checks pass, the schema-version function reports
 * `guard.migrationsVersion`, other functions report zero, and every write
 * statement (DML, DDL, GRANT, COPY, SET ROLE, nextval, ...) is recorded in
 * `guard.calls` and throws.
 */
// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: DC7 must observe every attempted SQL write before rejection. A real connection cannot safely exercise the mutation guard.
vi.mock("pg", async () => {
  const { createFakePgModule, createFakePgState } =
    await import("../issue-2067/fake-postgres");

  const state = createFakePgState({
    schemaVersion: () => guard.migrationsVersion,
    userCount: () => 0,
    tableRows: () => [],
    mode: () => "happy",
  });

  state.onWrite = (sql) => {
    guard.calls.push(`pg:${sql}`);
  };

  const connections = state.connections;
  connections.push = (...items) => {
    guard.pgConnections += items.length;

    return Array.prototype.push.apply(connections, items);
  };

  return createFakePgModule(state);
});

beforeEach(() => {
  guard.armed = false;
  guard.calls = [];
  guard.clientsCreated = 0;
  guard.pgConnections = 0;
  guard.migrationsVersion = null;
});

afterEach(() => {
  guard.armed = false;
  cleanupWrittenProofFiles();
});

async function armed<T>(run: () => Promise<T>): Promise<T> {
  guard.armed = true;

  try {
    return await run();
  } finally {
    guard.armed = false;
  }
}

// Must stay the first test in this file: it performs the module's first import.
describe("issue #2066 — test seam: importing the script does not run it (addendum item 1)", () => {
  it("importing the module triggers no detector call, no store or file write, no client and no process.exitCode change", async () => {
    const exitCodeBefore = process.exitCode;
    const command = await armed(() => loadCommand());

    expect(command.ranOnImport).toBe(false);
    expect(guard.calls).toEqual([]);
    expect(guard.clientsCreated).toBe(0);
    expect(guard.pgConnections).toBe(0);
    expect(process.exitCode).toBe(exitCodeBefore);
  });
});

describe("issue #2066 — DC7 no mutation at the command layer", () => {
  it("--help (addendum item 3) exits 0 without any DB/storage/file/config write or client", async () => {
    const result = await armed(() =>
      runCommand({
        argv: ["--help"],
        env: {
          ...LOCAL_TARGET_ENV,
          SUPABASE_SERVICE_ROLE_KEY: "acceptance-2066-fake-key",
        },
        store: new InMemoryDocumentCutoverProofStore(),
      }),
    );

    expect(result.exitCode).toBe(0);
    expect(guard.calls).toEqual([]);
    expect(guard.clientsCreated).toBe(0);
    expect(guard.pgConnections).toBe(0);
    expect(result.envMutations).toEqual([]);
  });

  it("DC7: a full assess run with injected fixture detectors and an in-memory store invokes no write method", async () => {
    const fixture = new DocumentEnvironmentFixture();
    fixture.seedRow("pdf_templates", {
      id: "acceptance-row",
      tenant_id: "acceptance-tenant",
    });
    const before = fixture.snapshot();

    const result = await armed(() =>
      runCommand({
        argv: [],
        env: LOCAL_TARGET_ENV,
        detectors: buildFixtureDetectors(fixture),
        store: new InMemoryDocumentCutoverProofStore(),
      }),
    );

    expect(result.exitCode).not.toBe(0);
    expect(guard.calls).toEqual([]);
    expect(fixture.attemptedWrites).toEqual([]);
    expect(fixture.snapshot()).toBe(before);
    expect(result.envMutations).toEqual([]);
  });

  it("DC7: a full assess run through the real detectors against a fake client invokes no DB/storage/file/config write", async () => {
    // Fake key values under both the current and the #2067 key names, so the
    // real detectors reach the (mocked) client before and after #2067.
    const result = await armed(() =>
      runCommand({
        argv: [],
        env: {
          ...LOCAL_TARGET_ENV,
          SUPABASE_SERVICE_ROLE_KEY: "acceptance-2066-fake-key",
        },
        store: new InMemoryDocumentCutoverProofStore(),
      }),
    );

    expect(result.exitCode).not.toBe(0);
    // Before #2067 addendum 4 the real detectors use a Supabase client; after
    // it they use the pg connection. Either way they reached a fake target.
    expect(guard.clientsCreated + guard.pgConnections).toBeGreaterThan(0);
    expect(guard.calls).toEqual([]);
    expect(result.envMutations).toEqual([]);
  });

  it("DC7: a full --verify run invokes no DB/storage/file/config write", async () => {
    // The proof file is written by the test before the guard is armed.
    const proof = await buildCleanProof(serverResolvedLocalIdentity());
    const file = writeTempProofFile(serializeProof(proof));
    // Read-only target fixture (ruling option A): the migrations table reports
    // the proof's schema version. Reads never count as writes; rpc stays a
    // throwing write spy.
    guard.migrationsVersion = proof.environment?.schemaVersion ?? null;

    const result = await armed(() =>
      runCommand({
        argv: ["--verify", file],
        env: LOCAL_TARGET_ENV,
        store: new InMemoryDocumentCutoverProofStore(),
      }),
    );

    expect(result.exitCode).toBe(0);
    expect(guard.calls).toEqual([]);
    expect(result.envMutations).toEqual([]);
  });
});
