import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { psql } from "./support/test-database";

const roots: string[] = [];

afterEach(() => {
  vi.unstubAllEnvs();

  for (const dir of roots.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe.skipIf(process.platform === "win32")(
  "the release real-stack tests' psql helper (PR 3028 review, note 9)",
  () => {
    it("stops on psql 15 for a hosted address before psql connects, as the shared runner does", () => {
      const root = mkdtempSync(path.join(os.tmpdir(), "n9-psql-"));
      roots.push(root);
      const ran = path.join(root, "ran");
      writeFileSync(
        path.join(root, "psql"),
        `#!/bin/sh\nif [ "$1" = "--version" ]; then echo "psql (PostgreSQL) 15.8"; exit 0; fi\ntouch "${ran}"\necho 1\n`,
        { mode: 0o755 },
      );
      vi.stubEnv("PATH", `${root}${path.delimiter}${process.env.PATH ?? ""}`);

      const hosted =
        "postgresql://postgres.abcdefghijklmnopqrst@aws-0-us-west-2.pooler.supabase.com:5432/postgres?sslmode=verify-full&sslrootcert=%2Fjob%2Froot.crt";

      expect(() => psql(hosted, "select 1")).toThrow(
        /psql 15\.8.*16 or later.*PGREQUIREAUTH/,
      );
      expect(existsSync(ran)).toBe(false);
    });

    it("asks no version of psql for a loopback address", () => {
      const root = mkdtempSync(path.join(os.tmpdir(), "n9-psql-"));
      roots.push(root);
      writeFileSync(
        path.join(root, "psql"),
        `#!/bin/sh\nif [ "$1" = "--version" ]; then echo "psql (PostgreSQL) 15.8"; exit 0; fi\necho 1\n`,
        { mode: 0o755 },
      );
      vi.stubEnv("PATH", `${root}${path.delimiter}${process.env.PATH ?? ""}`);

      expect(
        psql("postgresql://postgres@127.0.0.1:5432/postgres", "select 1"),
      ).toBe("1");
    });
  },
);
