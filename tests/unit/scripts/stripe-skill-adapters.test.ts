import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  cp,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { restoreStripeCoreGuidance } from "../../../scripts/lib/stripe-skill-adapters.mjs";

const repo = process.cwd();
const source = path.join(repo, "tests/fixtures/stripe-skill-refresh");
const roots: string[] = [];

async function putRaw(from: string, to: string) {
  await mkdir(to, { recursive: true });

  for (const entry of await readdir(from, { withFileTypes: true })) {
    if (entry.name === "source-manifest.json") {
      continue;
    }

    if (entry.isDirectory()) {
      await putRaw(path.join(from, entry.name), path.join(to, entry.name));
    } else {
      await cp(
        path.join(from, entry.name),
        path.join(to, entry.name.replace(/\.raw$/u, "")),
      );
    }
  }
}

const credentialBoundary = [
  "Never print, copy, commit or rotate credentials",
  "Product provisioning, CLI/plugin installs, terms acceptance",
  "require the corresponding explicit task scope",
];

async function fixture() {
  await mkdir(path.join(repo, ".tmp"), { recursive: true });
  const root = await mkdtemp(path.join(repo, ".tmp/stripe-adapter-test-"));
  roots.push(root);
  await mkdir(path.join(root, "scripts/refresh-overlays"), { recursive: true });
  await cp(
    path.join(repo, "scripts/refresh-overlays/stripe-core-guidance.json"),
    path.join(root, "scripts/refresh-overlays/stripe-core-guidance.json"),
  );
  await putRaw(source, path.join(root, ".agents/skills"));

  return root;
}

async function withSync(root: string) {
  await cp(
    path.join(repo, "scripts/sync-agent-skills.mjs"),
    path.join(root, "scripts/sync-agent-skills.mjs"),
  );
  await cp(path.join(repo, "scripts/lib"), path.join(root, "scripts/lib"), {
    recursive: true,
  });
  await mkdir(path.join(root, "docs/ai/skills/fixture"), { recursive: true });
  await writeFile(
    path.join(root, "docs/ai/skills/fixture/SKILL.md"),
    "---\nname: fixture\ndescription: Fixture\n---\n",
  );

  return () =>
    spawnSync(process.execPath, ["scripts/sync-agent-skills.mjs"], {
      cwd: root,
      encoding: "utf-8",
    });
}

afterEach(async () => {
  for (const root of roots.splice(0)) {
    await rm(root, { recursive: true, force: true });
  }
});

describe("current official Stripe bundle adapters", () => {
  it("keeps exact reviewed hosted source fixture hashes without claiming a Git commit", async () => {
    const raw: unknown = JSON.parse(
      await readFile(path.join(source, "source-manifest.json"), "utf-8"),
    );

    const manifest = z
      .looseObject({
        sourceIndexSha256: z.string(),
        files: z.record(z.string(), z.string()),
      })
      .parse(raw);

    expect(manifest).toStrictEqual(raw);
    expect(manifest.sourceIndexSha256).toBe(
      "4c8c92ec74c77fd0654fe80493c4ad0936dfe0df001d7d804aefc05c08d7d640",
    );

    for (const [file, hash] of Object.entries(manifest.files)) {
      expect(
        createHash("sha256")
          .update(await readFile(path.join(source, `${file}.raw`)))
          .digest("hex"),
      ).toBe(hash);
    }
  });

  it("restores approved version pins, quoted gift methods, tax classification and authorization through sync in all mirrors", async () => {
    const root = await fixture();
    const run = await withSync(root);
    const result = run();
    expect(result.status, result.stdout + result.stderr).toBe(0);

    for (const runtime of [".agents", ".cursor", ".claude"]) {
      for (const name of ["stripe-best-practices", "upgrade-stripe"]) {
        const content = await readFile(
          path.join(root, runtime, "skills", name, "SKILL.md"),
          "utf-8",
        );

        expect(content).toContain("packages/api/src/stripe/api-version.ts");
        expect(content).toContain("packages/api/package.json");
        expect(content).toContain(
          "never side effects of installing or refreshing",
        );

        for (const sentence of credentialBoundary) {
          expect(content).toContain(sentence);
        }

        expect(content).not.toContain(
          "Always use the latest API version and SDK",
        );
      }

      const payments = await readFile(
        path.join(root, runtime, "skills/stripe-best-practices/SKILL.md"),
        "utf-8",
      );

      expect(payments).toContain("Preserve Core's quoted payment method");
      expect(payments).not.toContain("Never include");
      expect(payments).not.toContain(
        `use ${String.fromCodePoint(96)}allowed_payment_method_types`,
      );
      expect(payments).toContain("2026-11-18.endive");
    }

    const before = await readFile(
      path.join(root, ".agents/skills/stripe-best-practices/SKILL.md"),
      "utf-8",
    );

    const second = run();
    expect(second.status, second.stdout + second.stderr).toBe(0);
    await expect(
      readFile(
        path.join(root, ".agents/skills/stripe-best-practices/SKILL.md"),
        "utf-8",
      ),
    ).resolves.toBe(before);
  });

  it("restores the credential and provisioning boundary when only upgrade-stripe is installed", async () => {
    const root = await fixture();
    await rm(path.join(root, ".agents/skills/stripe-best-practices"), {
      recursive: true,
    });
    const result = (await withSync(root))();
    expect(result.status, result.stdout + result.stderr).toBe(0);

    for (const runtime of [".agents", ".cursor", ".claude"]) {
      const text = await readFile(
        path.join(root, runtime, "skills/upgrade-stripe/SKILL.md"),
        "utf-8",
      );

      expect(text).toContain("<!-- CORE-OVERLAY-START -->");

      for (const sentence of credentialBoundary) {
        expect(text).toContain(sentence);
      }

      await expect(
        readFile(
          path.join(root, runtime, "skills/stripe-best-practices/SKILL.md"),
        ),
      ).rejects.toMatchObject({ code: "ENOENT" });
    }
  });

  it("rejects source drift before writing any Stripe file", async () => {
    const root = await fixture();

    const file = path.join(
      root,
      ".agents/skills/stripe-best-practices/SKILL.md",
    );

    const before = await readFile(file, "utf-8");
    const upgrade = path.join(root, ".agents/skills/upgrade-stripe/SKILL.md");
    await writeFile(
      upgrade,
      (await readFile(upgrade, "utf-8")).replace(
        "If the user specifies a target API version",
        "Unexpected vendor version-selection behavior",
      ),
    );
    await expect(restoreStripeCoreGuidance(root)).rejects.toThrow(
      "Core Stripe adapter no longer matches",
    );
    await expect(readFile(file, "utf-8")).resolves.toBe(before);
  });
});
