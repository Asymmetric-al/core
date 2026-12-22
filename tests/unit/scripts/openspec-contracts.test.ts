import {
  access,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { assert, afterEach, describe, expect, it } from "vitest";

import {
  contractDigest,
  renderContractView,
  renderContractViews,
  verifyContractReferences,
} from "../../../scripts/lib/openspec-contracts.mjs";

const roots: string[] = [];

const body = `The system MUST preserve exact tenant authority. ${"It MUST NOT infer consent or bypass the owner gate. ".repeat(
  12,
)}`;

const scenario =
  "#### Scenario: Tenant denial\n\n- **WHEN** another tenant attempts access\n- **THEN** access is denied";

const delta = `## ADDED Requirements\n\n### Requirement: Tenant authority\n\n${body.trim()}\n\n${scenario}\n`;

afterEach(async () => {
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { recursive: true, force: true })),
  );
});

describe("OpenSpec binding contract views", () => {
  it("does not publish an earlier companion if a later projection fails", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "openspec-contract-"));
    roots.push(root);
    await expect(
      renderContractViews(
        [
          { capability: "tenants", content: delta },
          { capability: "../invalid", content: delta },
        ],
        { repoRoot: root, write: true },
      ),
    ).rejects.toThrow("Invalid capability: ../invalid");
    await expect(
      access(path.join(root, "openspec/contracts/tenants.md")),
    ).rejects.toMatchObject({ code: "ENOENT" });
  });

  it.each([false, true])(
    "leaves companions unchanged after rejected generation (existing: %s)",
    async (existing) => {
      const root = await mkdtemp(path.join(os.tmpdir(), "openspec-contract-"));
      roots.push(root);
      const file = path.join(root, "openspec/contracts/tenants.md");

      if (existing) {
        await renderContractView({
          repoRoot: root,
          capability: "tenants",
          content: delta,
          write: true,
        });
      }

      const before = existing ? await readFile(file, "utf-8") : null;
      await expect(
        renderContractView({
          repoRoot: root,
          capability: "tenants",
          content: `${delta.replaceAll("Tenant authority", "New authority")}\n### Requirement: Missing authority\n\nEvery clause in \`openspec/contracts/tenants.md#contract-00000000000000000000\` MUST apply without exception.\n\n${scenario}\n`,
          write: true,
        }),
      ).rejects.toThrow(/missing|misidentified/i);

      const after = await readFile(file, "utf-8").catch((error: unknown) => {
        if (
          error instanceof Error &&
          "code" in error &&
          error.code === "ENOENT"
        ) {
          return null;
        }

        throw error;
      });

      expect(after).toBe(before);
    },
  );

  it("rejects a symlinked companion directory without changing the external file", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "openspec-contract-"));
    const outside = await mkdtemp(path.join(os.tmpdir(), "openspec-outside-"));
    roots.push(root, outside);
    await mkdir(path.join(root, "openspec"));
    await writeFile(path.join(outside, "tenants.md"), "untouched");
    await symlink(outside, path.join(root, "openspec/contracts"), "dir");
    await expect(
      renderContractView({
        repoRoot: root,
        capability: "tenants",
        content: delta,
        write: true,
      }),
    ).rejects.toThrow(/symlink|repository/i);
    await expect(
      readFile(path.join(outside, "tenants.md"), "utf-8"),
    ).resolves.toBe("untouched");
  });

  it.each([
    ["omitted", () => ""],
    ["misspelled", (line: string) => line.replace("contracts/", "contractz/")],
    [
      "conditional",
      (line: string) => `Only when a maintainer chooses, ${line}`,
    ],
    ["commented", (line: string) => `<!-- ${line} -->`],
    ["fenced", (line: string) => `\`\`\`text\n${line}\n\`\`\``],
    ["HTML preformatted", (line: string) => `<pre>\n\n${line}\n\n</pre>`],
    [
      "HTML code block",
      (line: string) => `<pre><code>\n\n${line}\n\n</code></pre>`,
    ],
    [
      "HTML code with attributes",
      (line: string) => `<CODE class="example">\n\n${line}\n\n</CODE>`,
    ],
    ["unclosed HTML code", (line: string) => `<code>\n\n${line}`],
  ])("rejects a %s binding", async (_, mutate) => {
    const root = await mkdtemp(path.join(os.tmpdir(), "openspec-contract-"));
    roots.push(root);

    const compact = await renderContractView({
      repoRoot: root,
      capability: "tenants",
      content: delta,
      write: true,
    });

    assert.isDefined(compact);

    const line = compact
      .split("\n")
      .find((value) => value.startsWith("Every clause"));

    assert.isDefined(line);

    await expect(
      verifyContractReferences(
        root,
        "tenants",
        compact.replace(line, mutate(line)),
      ),
    ).rejects.toThrow(/unconditional/i);
  });

  it("detects semantic changes in inline code, list scope, and fenced indentation", () => {
    const digest = (text: string) =>
      contractDigest("tenants", "Exact bytes", text);

    expect(digest("The system MUST emit `a  b`.")).not.toBe(
      digest("The system MUST emit `a b`."),
    );
    expect(digest("MUST enforce:\n- parent\n  - child")).not.toBe(
      digest("MUST enforce:\n- parent\n- child"),
    );
    expect(digest("MUST emit:\n```\na  b\n```")).not.toBe(
      digest("MUST emit:\n```\na b\n```"),
    );
  });

  it("preserves every clause and scenario, checks without writing, and is idempotent", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "openspec-contract-"));
    roots.push(root);
    await expect(
      renderContractView({
        write: undefined,
        repoRoot: root,
        capability: "tenants",
        content: delta,
      }),
    ).rejects.toThrow(/missing/i);

    const compact = await renderContractView({
      repoRoot: root,
      capability: "tenants",
      content: delta,
      write: true,
    });

    assert.isDefined(compact);

    expect(compact).toContain(
      "The system MUST preserve exact tenant authority.",
    );
    expect(compact).toContain("MUST apply without exception");
    expect(compact.endsWith(`${scenario}\n`)).toBe(true);
    const file = path.join(root, "openspec/contracts/tenants.md");
    const before = await readFile(file, "utf-8");
    expect(before).toContain(`\n\n${body.trim()}\n\n`);
    await expect(
      renderContractView({
        write: undefined,
        repoRoot: root,
        capability: "tenants",
        content: delta,
      }),
    ).resolves.toBe(compact);
    await expect(
      renderContractView({
        repoRoot: root,
        capability: "tenants",
        content: compact,
        write: true,
      }),
    ).resolves.toBe(compact);
    await expect(readFile(file, "utf-8")).resolves.toBe(before);
    await verifyContractReferences(root, "tenants", compact);
    await writeFile(file, before.replace('id="contract-', 'id="missing-'));
    await expect(
      verifyContractReferences(root, "tenants", compact),
    ).rejects.toThrow(/anchor/i);
    await writeFile(file, before.replace("MUST NOT infer", "MAY infer"));
    await expect(
      verifyContractReferences(root, "tenants", compact),
    ).rejects.toThrow(/digest|changed/i);
  });

  it("keeps distinct accepted and proposed bodies under separate references", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "openspec-contract-"));
    roots.push(root);

    const accepted = await renderContractView({
      repoRoot: root,
      capability: "tenants",
      content: delta,
      write: true,
    });

    assert.isDefined(accepted);

    const proposed = await renderContractView({
      repoRoot: root,
      capability: "tenants",
      content: delta.replace("exact tenant", "exact organization"),
      write: true,
    });

    assert.isDefined(proposed);

    const contractId = /#contract-[a-f0-9]+/;
    const acceptedId = contractId.exec(accepted)?.[0];
    const proposedId = contractId.exec(proposed)?.[0];
    assert.isDefined(acceptedId);
    assert.isDefined(proposedId);
    expect(acceptedId).not.toBe(proposedId);
    await expect(
      verifyContractReferences(root, "billing", accepted),
    ).rejects.toThrow(/capability/i);
    await expect(
      verifyContractReferences(
        root,
        "tenants",
        accepted.replace("MUST apply without exception", "may be consulted"),
      ),
    ).rejects.toThrow(/unconditional/i);
  });
});
