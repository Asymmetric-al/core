import { describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { runImportsSwitches } from "../../../../scripts/platform/imports-switches";
import { satisfyAll } from "./harness";
import { memoryWorld } from "./memory-world";

const TOKEN = "operator-token";

const ENVIRONMENT = {
  IMPORTS_SWITCHES_SUPABASE_URL: "http://127.0.0.1:54321",
  IMPORTS_SWITCHES_PUBLISHABLE_KEY: "test-anon-key",
  IMPORTS_SWITCHES_OPERATOR_TOKEN: TOKEN,
};

function setup(environment: Record<string, string> = ENVIRONMENT) {
  const world = memoryWorld();
  const lines: string[] = [];

  const transport = vi.fn<typeof fetch>(async (input, init) => {
    const request = new Request(input, init);

    const answer = await world.backend(
      request.headers.get("authorization") === `Bearer ${TOKEN}`
        ? "operator"
        : "nobody",
      new URL(request.url).pathname.split("/").at(-1) ?? "",
      z.record(z.string(), z.json()).parse(await request.json()),
    );

    return "code" in answer
      ? Response.json(
          { code: answer.code, message: "", details: null, hint: null },
          { status: 403 },
        )
      : Response.json(answer.data);
  });

  const run = async (...argv: string[]) => {
    const status = await runImportsSwitches({
      argv,
      environment,
      write: (line) => {
        lines.push(line);
      },
      transport,
    });

    return { status, line: lines.at(-1) ?? "" };
  };

  return { world, transport, lines, run };
}

const LOCAL = ["--project-ref", "local"];

describe("#2552 operations script", () => {
  it("records evidence, names what is missing and changes a switch as the operator", async () => {
    const { world, lines, run } = setup();
    const forA = [...LOCAL, "--tenant", world.A, "--target", "outside_helpers"];

    await run(
      "evidence",
      ...forA,
      "--gate",
      "o27",
      "--reference",
      "docs/o27.md",
    );

    const early = await run("on", ...forA, "--revision", "0");

    expect(early.status).toBe(1);
    expect(JSON.parse(early.line)).toMatchObject({
      outcome: "refused",
      code: "gates_missing",
      missing: ["o105"],
    });

    await run(
      "evidence",
      ...forA,
      "--gate",
      "o105",
      "--reference",
      "docs/o105.md",
    );
    await expect(run("on", ...forA, "--revision", "0")).resolves.toEqual({
      status: 0,
      line: '{"outcome":"changed","revision":1}',
    });

    const status = await run("status", ...LOCAL, "--tenant", world.A);

    expect(JSON.parse(status.line)).toMatchObject({
      switches: [{ target: "outside_helpers", is_on: true, revision: 1 }],
    });
    await expect(world.trail()).resolves.toMatchObject([
      { operator_id: world.operatorId, tenant_id: world.A },
    ]);
    expect(lines.join("\n")).not.toContain(TOKEN);
  });

  it("turns import reversal off for every ministry", async () => {
    const { world, run } = setup();

    await expect(
      run(
        "off",
        ...LOCAL,
        "--target",
        "import_reversal",
        "--everywhere",
        "--revision",
        "0",
      ),
    ).resolves.toMatchObject({ status: 0 });
    await expect(world.trail()).resolves.toMatchObject([
      { tenant_id: null, is_on: false },
    ]);
  });

  it.each([
    ["status", []],
    ["off", ["--target", "people_import", "--revision", "0"]],
    ["on", ["--target", "switch", "--revision", "0"]],
    [
      "evidence",
      ["--target", "switch", "--gate", "o29", "--reference", "docs/o29.md"],
    ],
  ])(
    "%s stops with an error for an ID that no organization has",
    async (command, options) => {
      const { world, run } = setup();

      const { status, line } = await run(
        command,
        ...LOCAL,
        "--tenant",
        "5e694d2e-e4b0-4438-9fa9-5f6e2564561e",
        ...options,
      );

      expect(status).toBe(1);
      expect(JSON.parse(line)).toMatchObject({
        outcome: "refused",
        code: "organization_unknown",
        reason: "No organization has this ID.",
      });
      await expect(world.trail()).resolves.toEqual([]);
      await expect(world.evidence()).resolves.toEqual([]);
    },
  );

  it.each([
    ["people_import", "people"],
    ["gift_file", "gift_batches"],
  ])(
    "leaves %s off and names %s while no owner can correct the results",
    async (target, family) => {
      const { world, run } = setup();
      await satisfyAll(world, world.A, target);

      const { status, line } = await run(
        "on",
        ...LOCAL,
        "--tenant",
        world.A,
        "--target",
        target,
        "--revision",
        "0",
      );

      expect(status).toBe(1);
      expect(JSON.parse(line)).toMatchObject({
        code: "correction_path_missing",
        missing: [family],
      });
      await expect(world.trail()).resolves.toEqual([]);
    },
  );

  it("is refused without an operator's token", async () => {
    const { world, run } = setup({
      ...ENVIRONMENT,
      IMPORTS_SWITCHES_OPERATOR_TOKEN: "someone-else",
    });

    const { status, line } = await run(
      "off",
      ...LOCAL,
      "--target",
      "import_reversal",
      "--everywhere",
      "--revision",
      "0",
    );

    expect(status).toBe(1);
    expect(JSON.parse(line)).toMatchObject({ code: "operator_needed" });
    await expect(world.trail()).resolves.toEqual([]);
  });

  it.each([
    ["no command", [], ENVIRONMENT],
    ["an actor", ["status", ...LOCAL, "--actor", "someone"], ENVIRONMENT],
    [
      "every ministry for a kind",
      [
        "off",
        ...LOCAL,
        "--target",
        "switch",
        "--everywhere",
        "--revision",
        "0",
      ],
      ENVIRONMENT,
    ],
    [
      "another project's address",
      [
        "status",
        "--project-ref",
        "abc",
        "--tenant",
        "5e694d2e-e4b0-4438-9fa9-5f6e2564561e",
      ],
      ENVIRONMENT,
    ],
    [
      "a missing token",
      ["status", ...LOCAL, "--tenant", "5e694d2e-e4b0-4438-9fa9-5f6e2564561e"],
      { ...ENVIRONMENT, IMPORTS_SWITCHES_OPERATOR_TOKEN: "" },
    ],
  ])("stops before any call with %s", async (_label, argv, environment) => {
    const { transport, run } = setup(environment);

    await expect(run(...argv)).resolves.toMatchObject({ status: 1 });
    expect(transport).not.toHaveBeenCalled();
  });
});
