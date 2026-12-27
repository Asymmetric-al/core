import { readFileSync } from "node:fs";
import path from "node:path";

import type { AuthContext } from "@asym/auth/context";
import { NextRequest, NextResponse } from "next/server";
import { vi } from "vitest";
import { z } from "zod";

import type { TelemetryPorts } from "../../../../packages/api/src/admin/imports-migration/telemetry";
import {
  assignmentId,
  tenantId,
  userId,
} from "../../../../packages/api/tests/unit/offline-supabase";

export const ROOT = path.resolve(import.meta.dirname, "../../../..");

export const read = (file: string) =>
  readFileSync(path.join(ROOT, file), "utf-8");

export const IMPORT_ID = "7b1a4c5e-3f0d-4e55-9a51-0d4c5b7e2f10";
export const FILE_NAME = "Smith family donors.csv";
export const IMPORT_NAME = "Smith family spring import";
export const HEADER = "Donor home phone";
export const CELL_VALUE = "Margaret Smith, 14 Orchard Lane";

export const CONTENT = [FILE_NAME, IMPORT_NAME, HEADER, CELL_VALUE];

export function databaseError() {
  return Object.assign(new Error(`duplicate key for ${CELL_VALUE}`), {
    name: "PostgrestError",
    code: "23505",
    details: `Key (${HEADER})=(${CELL_VALUE}) already exists in ${FILE_NAME}`,
    hint: IMPORT_NAME,
  });
}

export function recordedTelemetry() {
  const emitted: unknown[] = [];

  const setAttributes = vi.fn((attributes: unknown) => {
    emitted.push(attributes);
  });

  const end = vi.fn();

  const ports = {
    captureError: vi.fn((...[reported, ...rest]: [Error, ...unknown[]]) => {
      const { name, message, stack, cause } = reported;
      emitted.push(name, message, stack, cause, rest);
    }),
    captureMessage: vi.fn((...args: unknown[]) => {
      emitted.push(args);
    }),
    startTrace: vi.fn((...args: unknown[]) => {
      emitted.push(args);

      return { setAttributes, end };
    }),
  } satisfies TelemetryPorts;

  const consoles = (["error", "warn", "info", "log", "debug"] as const).map(
    (level) =>
      vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
        emitted.push(args);
      }),
  );

  return {
    ports,
    emitted,
    end,
    written: () => JSON.stringify(emitted),
    lines: () => consoles.flatMap((spy) => spy.mock.calls),
  };
}

export const staff: AuthContext = {
  assignment: {
    tenantId,
    assignmentId,
    userId,
    revision: "1",
    membershipRole: "staff",
    staffRole: "finance",
    isTenantAdmin: true,
  },
  userId,
  email: "staff@example.org",
  tenantId,
  role: "admin",
  profileId: "00000000-0000-4000-8000-000000000011",
  isAuthenticated: true,
  memberships: [],
};

export const request = () =>
  new NextRequest("http://localhost/api/admin/data-tools/imports", {
    headers: { authorization: "Bearer offline-user" },
  });

export const ok = () => NextResponse.json({ ok: true });

export const refusalBody = z.strictObject({
  error: z.string().min(1),
  requestId: z.uuid(),
  code: z.string(),
  nextStep: z.string().min(1),
});
