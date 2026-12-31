import { readdirSync, readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";
import { z } from "zod";

import { postgresRunArgs } from "../../../scripts/api-contract/stack.mjs";
import {
  CI_SERVICE_INITDB_ARGS,
  HOSTED_LIKE_INITDB_ARGS,
} from "../../../scripts/lib/database-locale.mjs";
import { parseWorkflowSource } from "../helpers/workflow-yaml";

const serviceSchema = z.looseObject({
  image: z.string().optional(),
  env: z.record(z.string(), z.unknown()).optional(),
});

const docSchema = z.looseObject({
  jobs: z
    .record(
      z.string(),
      z.looseObject({
        services: z.record(z.string(), serviceSchema).optional(),
      }),
    )
    .optional(),
});

const postgresServices = readdirSync(".github/workflows")
  .filter((file) => /\.ya?ml$/.test(file))
  .flatMap((file) => {
    const doc = docSchema.parse(
      parseWorkflowSource(readFileSync(`.github/workflows/${file}`, "utf-8")),
    );

    return Object.entries(doc.jobs ?? {}).flatMap(([job, { services }]) =>
      Object.entries(services ?? {})
        .filter(([, service]) => service.image?.includes("/core-ci-postgres:"))
        .map(([name, service]) => ({
          at: `${file} ${job}/${name}`,
          initdb: service.env?.POSTGRES_INITDB_ARGS,
        })),
    );
  });

describe("FR-26: every Postgres CI starts for migrations and tests sorts and folds text like hosted (ICU en-US, en_US.UTF-8)", () => {
  it("initializes every Postgres service with the hosted locale, including template0", () => {
    expect(postgresServices.length).toBeGreaterThan(0);
    expect(
      postgresServices
        .filter(({ initdb }) => initdb !== CI_SERVICE_INITDB_ARGS)
        .map(({ at, initdb }) => `${at}: ${String(initdb)}`),
    ).toEqual([]);
  });

  it("compiles no queries, like hosted, and does not wait for the disk of a server it throws away", () => {
    expect(CI_SERVICE_INITDB_ARGS).toBe(
      `${HOSTED_LIKE_INITDB_ARGS} -c jit=off -c fsync=off -c synchronous_commit=off -c full_page_writes=off`,
    );
  });

  it("starts the API contract stack's Postgres with the hosted locale", () => {
    const args = z.array(z.string()).parse(
      postgresRunArgs({
        name: "stack-pg",
        network: "stack-net",
        pgPort: 55_432,
        database: "asymmetrical_test",
      }),
    );

    const setting = `POSTGRES_INITDB_ARGS=${HOSTED_LIKE_INITDB_ARGS}`;

    expect(
      args.filter((arg) => arg.startsWith("POSTGRES_INITDB_ARGS=")),
    ).toEqual([setting]);
    expect(args[args.indexOf(setting) - 1]).toBe("-e");
    expect(args.indexOf(setting)).toBeLessThan(
      args.findIndex((arg) => arg.includes("/core-ci-postgres:")),
    );
  });

  it("initializes the OSS scanner Postgres cluster with the hosted locale and generates en_US.UTF-8 in its image", () => {
    const startServices = readFileSync(
      ".oss-scanner/start-services.sh",
      "utf-8",
    );

    const dockerfile = readFileSync(".oss-scanner/Dockerfile", "utf-8");

    expect(startServices).toContain(HOSTED_LIKE_INITDB_ARGS);
    expect(dockerfile).toMatch(/\blocales\b/);
    expect(dockerfile).toContain("locale-gen en_US.UTF-8");
  });
});
