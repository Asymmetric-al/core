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

import { formatSource } from "../../../scripts/lib/format-source.mts";
import { afterEach, describe, expect, it } from "vitest";

import {
  applyManagedSkillCompatibility,
  formatManagedSkillOutput,
} from "../../../scripts/lib/managed-skill-compatibility.mjs";

const repo = process.cwd();
const fixtureRoot = path.join(repo, "tests/fixtures/managed-skill-refresh");
const roots: string[] = [];

const emil = [
  "animate",
  "animate-expo",
  "animation-vocabulary",
  "apple-design",
  "ask-sonner",
  "break-ui",
  "emil-design-eng",
  "emil-prototype",
  "improve-animations",
  "learn-taste",
  "mobile-native",
  "pick-ui-library",
  "review-animations",
  "write-swift",
];

const componentsLegacy = JSON.parse(
  await readFile(
    path.join(fixtureRoot, "components-build-legacy-guidance.json"),
    "utf-8",
  ),
) as {
  files: Record<string, string>;
  compiledState: string;
  compiledRender: string;
  compiledComposition: string;
  compiledChapter4: string;
  compiledToc: string;
  skillIndex: string;
  readmeIndex: string;
  compositionIndex: string;
  retainedCompiledSections: Record<string, string>;
  retainedSectionMetadata: Record<string, string>;
};

// The full previous-Core capture predates this correction. Restore the
// independently captured legacy composition/state blocks and literal helper
// recipes into it; no input or expected text is derived from adapter rules.
// Historical raw/rights captures remain unchanged.
const componentsPrevious = JSON.parse(
  await readFile(
    path.join(fixtureRoot, "components-build-previous-core.json"),
    "utf-8",
  ),
) as {
  files: Record<string, string>;
  retainedCompiledSections: Record<string, string>;
  retainedSectionMetadata: Record<string, string>;
};

const componentsRawFiles: Record<string, string> = {
  ...componentsPrevious.files,
  ...componentsLegacy.files,
  "references/upstream.md":
    "---\nsource_name: nolly-studio/components-build-skill\nskills_lock_hash: original-upstream-hash\n---\n\nOriginal provenance remains unchanged.\n",
  "references/LICENSE.md": "MIT\nOriginal rights notice.\n",
  "references/original.md.raw": "Original raw source: clsx and twMerge.\n",
};

function restoreCompiledChapter(number: number, raw: string) {
  const content = componentsRawFiles["AGENTS.md"]!;
  const headings = [...content.matchAll(/^## (\d+)\. /gmu)];
  const index = headings.findIndex((heading) => Number(heading[1]) === number);

  if (index === -1) {
    throw new Error("Missing independent compiled fixture chapter");
  }

  const from = headings[index]!.index;
  const through = headings[index + 1]?.index ?? content.length;
  componentsRawFiles["AGENTS.md"] =
    content.slice(0, from) + raw.trimEnd() + "\n\n" + content.slice(through);
}

restoreCompiledChapter(4, componentsLegacy.compiledChapter4);

restoreCompiledChapter(6, componentsLegacy.compiledState);

restoreCompiledChapter(9, componentsLegacy.compiledRender);

componentsRawFiles["AGENTS.md"] =
  componentsRawFiles["AGENTS.md"]!.replace(
    /^9\. \[Render Composition\].+\n[ \t]+- 9\.1.+$/mu,
    componentsLegacy.compiledToc.trim(),
  ).replace(
    'import { cn } from "@asym/ui/lib/utils";',
    'import { cn } from "@/lib/utils";',
  ) +
  "\n## 17. Unrelated retained chapter\n\nSentinel guidance remains unchanged.\n";

componentsRawFiles["rules/overview.md"] = componentsRawFiles[
  "rules/overview.md"
]!.replace(
  'import { cn } from "@asym/ui/lib/utils";',
  'import { cn } from "@/lib/utils";',
);

componentsRawFiles["rules/styling.md"] = componentsRawFiles[
  "rules/styling.md"
]!.replace(
  'import { cn } from "@asym/ui/lib/utils";',
  'import { type ClassValue, clsx } from "clsx";\nimport { twMerge } from "tailwind-merge";\n\nexport function cn(...inputs: ClassValue[]) {\n  return twMerge(clsx(inputs));\n}',
);

componentsRawFiles["SKILL.md"] =
  componentsRawFiles["SKILL.md"]!.replace(
    /^\|\s*9\s*\|.+$/mu,
    componentsLegacy.skillIndex
      .split("\n")
      .find((line: string) => /^\|\s*9\s*\|/u.test(line))!,
  ) + "\nExisting Base UI overlay stays intact.\n";

componentsRawFiles["README.md"] = componentsRawFiles["README.md"]!.replace(
  /^\|\s*9\s*\|.+$/mu,
  componentsLegacy.readmeIndex
    .split("\n")
    .find((line: string) => /^\|\s*9\s*\|/u.test(line))!,
);

async function componentsFixture() {
  await mkdir(path.join(repo, ".tmp"), { recursive: true });
  const root = await mkdtemp(path.join(repo, ".tmp/components-build-test-"));
  roots.push(root);

  for (const [relative, content] of Object.entries(componentsRawFiles)) {
    const file = path.join(root, relative);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, content);
  }

  return root;
}

async function componentsSyncFixture() {
  const raw = await componentsFixture();

  const root = await mkdtemp(
    path.join(repo, ".tmp/components-build-sync-test-"),
  );

  roots.push(root);
  await mkdir(path.join(root, "scripts"), { recursive: true });
  await cp(
    path.join(repo, "scripts/sync-agent-skills.mjs"),
    path.join(root, "scripts/sync-agent-skills.mjs"),
  );
  await cp(path.join(repo, "scripts/lib"), path.join(root, "scripts/lib"), {
    recursive: true,
  });
  await cp(
    path.join(repo, "scripts/refresh-overlays"),
    path.join(root, "scripts/refresh-overlays"),
    { recursive: true },
  );
  await mkdir(path.join(root, "docs/ai/skills"), { recursive: true });
  await cp(raw, path.join(root, "docs/ai/skills/components-build"), {
    recursive: true,
  });

  return root;
}

function syncComponents(root: string) {
  return spawnSync(process.execPath, ["scripts/sync-agent-skills.mjs"], {
    cwd: root,
    encoding: "utf-8",
    timeout: 30_000,
  });
}

async function snapshotDocuments(root: string) {
  const files: Record<string, string> = {};

  const visit = async (relative: string): Promise<void> => {
    for (const entry of await readdir(path.join(root, relative), {
      withFileTypes: true,
    })) {
      const file = path.join(relative, entry.name);

      if (entry.isDirectory()) {
        await visit(file);
      } else {
        files[file] = await readFile(path.join(root, file), "utf-8");
      }
    }
  };

  for (const relative of ["docs", ".agents", ".cursor", ".claude"]) {
    await visit(relative);
  }

  return files;
}

async function rawTree(name: string, target: string, relative = "") {
  await mkdir(path.join(target, relative), { recursive: true });

  for (const entry of await readdir(path.join(fixtureRoot, name, relative), {
    withFileTypes: true,
  })) {
    const from = path.join(fixtureRoot, name, relative, entry.name);

    if (entry.isDirectory()) {
      await rawTree(name, target, path.join(relative, entry.name));
    } else {
      await cp(
        from,
        path.join(target, relative, entry.name.replace(/\.raw$/u, "")),
      );
    }
  }
}

async function fixture(names: string[]) {
  const root = await mkdtemp(path.join(repo, ".tmp/managed-refresh-test-"));
  roots.push(root);
  await mkdir(path.join(root, "scripts"), { recursive: true });
  await cp(
    path.join(repo, "scripts/refresh-upstream-skills.mjs"),
    path.join(root, "scripts/refresh-upstream-skills.mjs"),
  );
  await cp(path.join(repo, "scripts/lib"), path.join(root, "scripts/lib"), {
    recursive: true,
  });
  await cp(
    path.join(repo, "scripts/refresh-overlays"),
    path.join(root, "scripts/refresh-overlays"),
    { recursive: true },
  );
  await cp(
    path.join(repo, "skills-lock.json"),
    path.join(root, "skills-lock.json"),
  );

  for (const name of names) {
    await cp(
      path.join(repo, "docs/ai/skills", name),
      path.join(root, "docs/ai/skills", name),
      { recursive: true },
    );
    await rawTree(name, path.join(root, ".agents/skills", name));
  }

  return root;
}

function refresh(root: string, source: string) {
  return spawnSync(
    process.execPath,
    ["scripts/refresh-upstream-skills.mjs", "--only=" + source],
    { cwd: root, encoding: "utf-8", timeout: 30_000 },
  );
}

afterEach(async () => {
  for (const root of roots.splice(0)) {
    await rm(root, { recursive: true, force: true });
  }
});

describe("reviewed raw managed-skill restoration", () => {
  it.each(
    [false, true].flatMap((adapted) =>
      [
        'const module = import("./cn")',
        'const module = import ("./cn")',
        'const module = import\n("./cn")',
        'const location = import.meta.resolve("./cn")',
        'const module = import/* lazy */("./cn")',
        'const module = import /* lazy */ ("./cn")',
        'const module = import // lazy\n("./cn")',
        'const location = import /* source */ .meta.resolve("./cn")',
      ].map((expression) => [adapted, expression] as const),
    ),
  )(
    "allows import expressions before semicolon-free exports (adapted=%s, %s)",
    async (adapted, expression) => {
      const root = await componentsFixture();

      if (adapted) {
        await applyManagedSkillCompatibility("components-build", root);
      }

      const file = path.join(root, "rules/definitions.md");
      const fence = String.fromCharCode(96).repeat(3);
      const example = expression + '\nexport { Button } from "@base-ui/react"';
      await writeFile(
        file,
        (await readFile(file, "utf-8")) +
          "\n" +
          fence +
          "tsx\n" +
          example +
          "\n" +
          fence +
          "\n",
      );
      await expect(
        applyManagedSkillCompatibility("components-build", root),
      ).resolves.toBeUndefined();
      await expect(readFile(file, "utf-8")).resolves.toContain(example);
    },
  );

  it.each(
    [false, true].flatMap((adapted) =>
      [
        'import { cn as mergeClasses } from "@legacy/ui/utils";',
        'import { other as cn } from "@legacy/ui/utils";',
        'import cn from "@legacy/ui/utils";',
        'import * as cn from "@legacy/ui/utils";',
        'export { cn as mergeClasses } from "@legacy/ui/utils";',
        'export { other as cn } from "@legacy/ui/utils";',
        'import type { cn } from "@legacy/ui/utils";',
        'import { type cn } from "@legacy/ui/utils";',
        'export type { cn } from "@legacy/ui/utils";',
      ].map((statement) => [adapted, statement] as const),
    ),
  )(
    "rejects static cn ownership drift including aliases and type-only declarations (adapted=%s, %s)",
    async (adapted, statement) => {
      const root = await componentsFixture();

      if (adapted) {
        await applyManagedSkillCompatibility("components-build", root);
      }

      const file = path.join(root, "rules/definitions.md");
      const fence = String.fromCharCode(96).repeat(3);
      await writeFile(
        file,
        (await readFile(file, "utf-8")) +
          "\n" +
          fence +
          "tsx\n" +
          statement +
          "\n" +
          fence +
          "\n",
      );
      const before = new Map<string, string>();

      for (const relative of Object.keys(componentsRawFiles)) {
        before.set(
          relative,
          await readFile(path.join(root, relative), "utf-8"),
        );
      }

      await expect(
        applyManagedSkillCompatibility("components-build", root),
      ).rejects.toThrow("cn import");

      for (const [relative, expected] of before) {
        await expect(
          readFile(path.join(root, relative), "utf-8"),
        ).resolves.toBe(expected);
      }
    },
  );

  it("adapts the advertised definitions utility without publishing another primitive state implementation", async () => {
    const root = await componentsFixture();
    await applyManagedSkillCompatibility("components-build", root);

    const definitions = await readFile(
      path.join(root, "rules/definitions.md"),
      "utf-8",
    );

    expect(definitions).not.toContain("useControllableState");
    expect(definitions).toContain('import { cn } from "@asym/ui/lib/utils";');
    expect(definitions).toContain("A caller may own");
    expect(definitions).toContain("### Classification Decision Flow");
    expect(definitions).toContain("### Key Vocabulary");
  });

  it("rejects a drifted definitions state recipe before writing any document", async () => {
    const root = await componentsFixture();
    const file = path.join(root, "rules/definitions.md");
    await writeFile(
      file,
      (await readFile(file, "utf-8")).replace(
        "return [value, setValue];",
        "return [state, setState];",
      ),
    );
    const before = new Map<string, string>();

    for (const relative of Object.keys(componentsRawFiles)) {
      before.set(relative, await readFile(path.join(root, relative), "utf-8"));
    }

    await expect(
      applyManagedSkillCompatibility("components-build", root),
    ).rejects.toThrow("guidance drifted");

    for (const [relative, expected] of before) {
      await expect(readFile(path.join(root, relative), "utf-8")).resolves.toBe(
        expected,
      );
    }
  });

  it.each([false, true])(
    "rejects an extra definitions state recipe (adapted=%s) before writes",
    async (adapted) => {
      const root = await componentsFixture();

      if (adapted) {
        await applyManagedSkillCompatibility("components-build", root);
      }

      const file = path.join(root, "rules/definitions.md");
      const fence = String.fromCharCode(96).repeat(3);
      await writeFile(
        file,
        (await readFile(file, "utf-8")) +
          "\n" +
          fence +
          "tsx\nfunction useControllableState() { return [false, () => {}]; }\n" +
          fence +
          "\n",
      );
      const before = new Map<string, string>();

      for (const relative of Object.keys(componentsRawFiles)) {
        before.set(
          relative,
          await readFile(path.join(root, relative), "utf-8"),
        );
      }

      await expect(
        applyManagedSkillCompatibility("components-build", root),
      ).rejects.toThrow("components-build");

      for (const [relative, expected] of before) {
        await expect(
          readFile(path.join(root, relative), "utf-8"),
        ).resolves.toBe(expected);
      }
    },
  );

  it("restores Base UI composition and state from independent legacy guidance fixtures", async () => {
    const root = await componentsFixture();
    await applyManagedSkillCompatibility("components-build", root);

    const render = await readFile(
      path.join(root, "rules/as-child.md"),
      "utf-8",
    );

    const state = await readFile(path.join(root, "rules/state.md"), "utf-8");

    const composition = await readFile(
      path.join(root, "rules/composition.md"),
      "utf-8",
    );

    const compiled = await readFile(path.join(root, "AGENTS.md"), "utf-8");
    expect(render).toContain("DialogTrigger render={<Button");
    expect(render).toContain("buttonVariants");
    expect(render).toContain("<a href=");
    expect(render).toContain("ref={ref}");
    expect(render).toContain("{...props}");
    expect(render).toContain("nativeButton={false}");
    expect(render).not.toMatch(/<Button[^>]*render=\{<a/u);

    for (const content of [render, state, composition, compiled]) {
      expect(content).not.toContain("@radix-ui/");
      expect(content).not.toMatch(
        /<Slot\b|\basChild(?:\s*=|\s*>|,)|useControllableState/u,
      );
    }

    expect(state).toContain("defaultChecked");
    expect(state).toContain("onCheckedChange");
    expect(state).toContain("defaultValue");
    expect(state).toContain("onValueChange");
    expect(composition).toContain(
      'from "@asym/ui/components/shadcn/accordion"',
    );
    expect(composition).not.toContain("createContext");

    const metadata = await readFile(
      path.join(root, "rules/_sections.md"),
      "utf-8",
    );

    expect(metadata).toContain("## 9. Render Composition (as-child)");
    expect(metadata).not.toMatch(/useControllableState|Radix UI Slot/u);
    expect(compiled).toContain("## 9. Render Composition");
    expect(compiled).toContain("[Render Composition](#9-render-composition)");
    expect(compiled).toContain(
      "## 17. Unrelated retained chapter\n\nSentinel guidance remains unchanged.",
    );
  });

  it("restores compiled composition prose around Core's flat exports and primitive state ownership", async () => {
    const root = await componentsFixture();
    await applyManagedSkillCompatibility("components-build", root);
    const compiled = await readFile(path.join(root, "AGENTS.md"), "utf-8");

    const chapter = compiled.slice(
      compiled.indexOf("## 4. Composition\n"),
      compiled.indexOf("## 6. State\n"),
    );

    expect(chapter).toContain('from "@asym/ui/components/shadcn/accordion"');
    expect(chapter).toContain('<Accordion defaultValue={["details"]}>');
    expect(chapter).toContain("Import the existing flat exports");
    expect(chapter).toContain("owns the existing primitive's state");
    expect(chapter).toContain("already own state coordination");
    expect(chapter).not.toMatch(
      /Use React Context to share state|Export components as a namespace|Namespace Exports|Context for State|manages shared state using Context/u,
    );
    expect(chapter).not.toMatch(
      /A simple wrapper for each item:|Handles user interaction:|Displays the main content:/u,
    );
    expect(chapter).not.toMatch(
      /<Accordion\.Root|<Accordion[^>]*\b(?:open|setOpen)=/u,
    );
  });

  it("restores the components shared cn contract without changing provenance, rights or raw source", async () => {
    const root = await componentsFixture();
    await applyManagedSkillCompatibility("components-build", root);
    const first = new Map<string, string>();

    for (const relative of Object.keys(componentsRawFiles)) {
      const actual = await readFile(path.join(root, relative), "utf-8");
      first.set(relative, actual);

      if (relative.startsWith("references/")) {
        expect(actual, relative).toBe(componentsRawFiles[relative]);
      } else if (
        [
          "SKILL.md",
          "README.md",
          "AGENTS.md",
          "rules/overview.md",
          "rules/styling.md",
          "rules/npm.md",
        ].includes(relative)
      ) {
        expect(actual, relative).toContain(
          'import { cn } from "@asym/ui/lib/utils";',
        );
        expect(actual, relative).toContain("non-operative in Core");
      }
    }

    const styling = first.get("rules/styling.md")!;
    expect(styling).not.toContain("export function cn(");
    expect(styling).not.toContain("twMerge(");
    expect(styling).toContain('cn("px-4 py-2", "px-8")');
    expect(styling).toContain('cn("bg-primary", "bg-background")');
    expect(styling).not.toMatch(/bg-(?:red|blue)-500/u);
    expect(first.get("AGENTS.md")).not.toContain("twMerge(");
    expect(first.get("AGENTS.md")).not.toContain('from "@/lib/utils"');
    expect(first.get("rules/overview.md")).not.toContain('from "@/lib/utils"');
    expect(first.get("rules/npm.md")).toMatch(
      /"tailwind-merge"\s*:\s*"\^2\.0\.0"/u,
    );
    expect(first.get("SKILL.md")).toContain(
      "Existing Base UI overlay stays intact.",
    );

    for (const author of ["Hayden Bleasel", "shadcn", "Jordan Gilliam"]) {
      expect(first.get("README.md")).toContain(author);
    }

    // Formatting the restored Markdown must not invalidate the owned notice.
    for (const [relative, content] of first) {
      if (relative.startsWith("references/")) {
        continue;
      }

      const formatted = await formatSource(relative, content, "managed");
      await writeFile(path.join(root, relative), formatted);
      first.set(relative, formatted);
    }

    await applyManagedSkillCompatibility("components-build", root);

    for (const [relative, expected] of first) {
      await expect(readFile(path.join(root, relative), "utf-8")).resolves.toBe(
        expected,
      );
    }
  });

  it("accepts the actual formatted canonical components documents byte-for-byte", async () => {
    const root = await componentsFixture();
    await cp(path.join(repo, "docs/ai/skills/components-build"), root, {
      recursive: true,
    });
    const before = new Map<string, string>();

    for (const relative of Object.keys(componentsRawFiles)) {
      if (relative.startsWith("references/")) {
        continue;
      }

      before.set(relative, await readFile(path.join(root, relative), "utf-8"));
    }

    await applyManagedSkillCompatibility("components-build", root);

    for (const [relative, content] of before) {
      await expect(readFile(path.join(root, relative), "utf-8")).resolves.toBe(
        content,
      );
    }
  });

  it("preserves unrelated compiled chapters from the reviewed baseline byte-for-byte", async () => {
    const compiled = await readFile(
      path.join(repo, "docs/ai/skills/components-build/AGENTS.md"),
      "utf-8",
    );

    const headings = [...compiled.matchAll(/^## (\d+)\. /gmu)];

    for (const [chapter, expected] of Object.entries(
      componentsPrevious.retainedCompiledSections,
    )) {
      const index = headings.findIndex((heading) => heading[1] === chapter);
      expect(index, chapter).toBeGreaterThanOrEqual(0);

      const section = compiled.slice(
        headings[index]!.index,
        headings[index + 1]?.index,
      );

      expect(createHash("sha256").update(section).digest("hex"), chapter).toBe(
        expected,
      );
    }
  });

  it("preserves every unrelated compilation metadata section byte-for-byte", async () => {
    const metadata = await readFile(
      path.join(repo, "docs/ai/skills/components-build/rules/_sections.md"),
      "utf-8",
    );

    const headings = [...metadata.matchAll(/^## (\d+)\. /gmu)];

    for (const [chapter, expected] of Object.entries(
      componentsPrevious.retainedSectionMetadata,
    )) {
      const index = headings.findIndex((heading) => heading[1] === chapter);
      expect(index, chapter).toBeGreaterThanOrEqual(0);

      const section = metadata.slice(
        headings[index]!.index,
        headings[index + 1]?.index,
      );

      expect(createHash("sha256").update(section).digest("hex"), chapter).toBe(
        expected,
      );
    }
  });

  it("rejects drifted compiled composition prose before writing any reviewed document", async () => {
    const root = await componentsFixture();
    const file = path.join(root, "AGENTS.md");
    await writeFile(
      file,
      (await readFile(file, "utf-8")).replace(
        "Namespace Exports",
        "Unreviewed Export Policy",
      ),
    );
    const before = new Map<string, string>();

    for (const relative of Object.keys(componentsRawFiles)) {
      before.set(relative, await readFile(path.join(root, relative), "utf-8"));
    }

    await expect(
      applyManagedSkillCompatibility("components-build", root),
    ).rejects.toThrow("guidance drifted");

    for (const [relative, content] of before) {
      await expect(readFile(path.join(root, relative), "utf-8")).resolves.toBe(
        content,
      );
    }
  });

  it("rejects a drifted components helper before writing any of the reviewed documents", async () => {
    const root = await componentsFixture();
    const file = path.join(root, "rules/styling.md");
    await writeFile(
      file,
      (await readFile(file, "utf-8")).replace(
        "return twMerge(clsx(inputs));",
        "return twMerge(inputs);",
      ),
    );
    const before = new Map<string, string>();

    for (const relative of Object.keys(componentsRawFiles)) {
      before.set(relative, await readFile(path.join(root, relative), "utf-8"));
    }

    await expect(
      applyManagedSkillCompatibility("components-build", root),
    ).rejects.toThrow("components-build");

    for (const [relative, content] of before) {
      await expect(readFile(path.join(root, relative), "utf-8")).resolves.toBe(
        content,
      );
    }
  });

  it.each([
    "rules/as-child.md",
    "rules/state.md",
    "rules/composition.md",
    "rules/_sections.md",
  ])(
    "rejects unreviewed %s restoration before any document writes",
    async (relative) => {
      const root = await componentsFixture();
      const file = path.join(root, relative);
      await writeFile(
        file,
        (await readFile(file, "utf-8")).replace(
          relative === "rules/_sections.md"
            ? /useControllableState/u
            : /impact:/u,
          "changedGuidance",
        ),
      );
      const before = new Map<string, string>();

      for (const name of Object.keys(componentsRawFiles)) {
        before.set(name, await readFile(path.join(root, name), "utf-8"));
      }

      await expect(
        applyManagedSkillCompatibility("components-build", root),
      ).rejects.toThrow("guidance drifted");

      for (const [name, body] of before) {
        await expect(readFile(path.join(root, name), "utf-8")).resolves.toBe(
          body,
        );
      }
    },
  );

  it.each(["SKILL.md", "README.md"])(
    "rejects a drifted %s composition index before any document writes",
    async (relative) => {
      const root = await componentsFixture();
      const file = path.join(root, relative);
      await writeFile(
        file,
        (await readFile(file, "utf-8")).replace(
          "Radix Slot composition pattern",
          "Unreviewed composition pattern",
        ),
      );
      const before = new Map<string, string>();

      for (const name of Object.keys(componentsRawFiles)) {
        before.set(name, await readFile(path.join(root, name), "utf-8"));
      }

      await expect(
        applyManagedSkillCompatibility("components-build", root),
      ).rejects.toThrow("index drifted");

      for (const [name, body] of before) {
        await expect(readFile(path.join(root, name), "utf-8")).resolves.toBe(
          body,
        );
      }
    },
  );

  it.each(
    (
      [
        ["AGENTS.md", false],
        ["AGENTS.md", true],
        ["rules/overview.md", false],
        ["rules/overview.md", true],
        ["rules/styling.md", false],
        ["rules/styling.md", true],
      ] as const
    ).flatMap(([relative, adapted]) =>
      [
        'import { cn } from "@legacy/ui/utils";',
        'import{ cn } from "@legacy/ui/utils";',
        'import { cn }from "@legacy/ui/utils";',
        'import{ cn }from "@legacy/ui/utils";',
      ].map((legacyImport) => [relative, adapted, legacyImport] as const),
    ),
  )(
    "rejects a drifted cn import in %s (adapted=%s, %s) despite another valid import",
    async (relative, adapted, legacyImport) => {
      const root = await componentsFixture();

      if (adapted) {
        await applyManagedSkillCompatibility("components-build", root);
      }

      const file = path.join(root, relative);
      let content = await readFile(file, "utf-8");
      const shared = 'import { cn } from "@asym/ui/lib/utils";';

      if (adapted) {
        const noticeFrom = content.indexOf("<!-- CORE-COMPONENTS-CN-START -->");

        const noticeThrough =
          content.indexOf("<!-- CORE-COMPONENTS-CN-END -->") +
          "<!-- CORE-COMPONENTS-CN-END -->".length;

        let at = content.indexOf(shared);

        if (at >= noticeFrom && at < noticeThrough) {
          at = content.indexOf(shared, noticeThrough);
        }

        expect(at).toBeGreaterThan(0);
        content =
          content.slice(0, at) +
          content.slice(at).replace(shared, legacyImport);
      } else if (relative === "rules/styling.md") {
        const guidance = JSON.parse(
          await readFile(
            path.join(
              repo,
              "scripts/refresh-overlays/components-build-cn.json",
            ),
            "utf-8",
          ),
        );

        const rule = guidance.replacements.find(
          (row: { path: string; allowRepeatedCore?: boolean }) =>
            row.path === relative && row.allowRepeatedCore,
        );

        expect(content).toContain(rule.upstream);
        content = content.replace(rule.upstream, legacyImport);
      } else {
        expect(content).toContain('import { cn } from "@/lib/utils";');
        content = content.replace(
          'import { cn } from "@/lib/utils";',
          legacyImport,
        );
      }

      const fence = String.fromCharCode(96).repeat(3);
      await writeFile(
        file,
        content + "\n" + fence + "tsx\n" + shared + "\n" + fence + "\n",
      );
      const before = new Map<string, string>();

      for (const name of Object.keys(componentsRawFiles)) {
        before.set(name, await readFile(path.join(root, name), "utf-8"));
      }

      await expect(
        applyManagedSkillCompatibility("components-build", root),
      ).rejects.toThrow("components-build");

      for (const [name, body] of before) {
        await expect(readFile(path.join(root, name), "utf-8")).resolves.toBe(
          body,
        );
      }
    },
  );

  it.each([
    [String.fromCharCode(96).repeat(3), 'tsx title="Trigger"'],
    [String.fromCharCode(96).repeat(4), 'jsx title="Trigger"'],
    ["~~~", 'typescript title="Trigger"'],
    ["~~~~", 'javascript title="Trigger"'],
  ])(
    "rejects legacy code in %s fences with %s attributes before writes",
    async (fence, info) => {
      const root = await componentsFixture();
      const file = path.join(root, "rules/composition.md");
      await writeFile(
        file,
        componentsRawFiles["rules/composition.md"] +
          "\n" +
          fence +
          info +
          "\n<Slot asChild />;\n" +
          fence +
          "\n",
      );
      const before = new Map<string, string>();

      for (const name of Object.keys(componentsRawFiles)) {
        before.set(name, await readFile(path.join(root, name), "utf-8"));
      }

      await expect(
        applyManagedSkillCompatibility("components-build", root),
      ).rejects.toThrow("composition or state implementation");

      for (const [name, body] of before) {
        await expect(readFile(path.join(root, name), "utf-8")).resolves.toBe(
          body,
        );
      }
    },
  );

  it("rejects an extra active legacy host recipe before adapting other documents", async () => {
    const root = await componentsFixture();
    const file = path.join(root, "rules/composition.md");
    const fence = String.fromCharCode(96).repeat(3);
    await writeFile(
      file,
      componentsRawFiles["rules/composition.md"] +
        "\n" +
        fence +
        "tsx\n<Slot asChild />;\n" +
        fence +
        "\n",
    );
    const before = new Map<string, string>();

    for (const name of Object.keys(componentsRawFiles)) {
      before.set(name, await readFile(path.join(root, name), "utf-8"));
    }

    await expect(
      applyManagedSkillCompatibility("components-build", root),
    ).rejects.toThrow("composition or state implementation");

    for (const [name, body] of before) {
      await expect(readFile(path.join(root, name), "utf-8")).resolves.toBe(
        body,
      );
    }
  });

  it.each(["semantic drift", "duplicate marker"])(
    "rejects components notice %s without publishing any document",
    async (drift) => {
      const root = await componentsFixture();
      await applyManagedSkillCompatibility("components-build", root);
      const file = path.join(root, "rules/npm.md");
      const content = await readFile(file, "utf-8");
      await writeFile(
        file,
        drift === "semantic drift"
          ? content.replace("non-operative in Core", "required in Core")
          : content.replace(
              "<!-- CORE-COMPONENTS-CN-START -->",
              "<!-- CORE-COMPONENTS-CN-START -->\n<!-- CORE-COMPONENTS-CN-START -->",
            ),
      );
      const before = new Map<string, string>();

      for (const relative of Object.keys(componentsRawFiles)) {
        before.set(
          relative,
          await readFile(path.join(root, relative), "utf-8"),
        );
      }

      await expect(
        applyManagedSkillCompatibility("components-build", root),
      ).rejects.toThrow("notice drifted");

      for (const [relative, expected] of before) {
        await expect(
          readFile(path.join(root, relative), "utf-8"),
        ).resolves.toBe(expected);
      }
    },
  );

  it("keeps canonical and all three mirrors identical after raw components restoration and sync", async () => {
    const root = await componentsSyncFixture();
    const first = syncComponents(root);
    expect(first.status, first.stdout + first.stderr).toBe(0);
    const mirrored = new Map<string, string>();

    for (const runtime of [".agents", ".cursor", ".claude"]) {
      for (const relative of Object.keys(componentsRawFiles)) {
        const file = path.join(
          root,
          runtime,
          "skills/components-build",
          relative,
        );

        const content = await readFile(file, "utf-8");

        const canonical = path.join(
          root,
          "docs/ai/skills/components-build",
          relative,
        );

        expect(content, file).toBe(await readFile(canonical, "utf-8"));
        mirrored.set(file, content);
        mirrored.set(canonical, content);

        if (relative.startsWith("references/")) {
          expect(content, file).toBe(componentsRawFiles[relative]);
        } else if (
          [
            "SKILL.md",
            "README.md",
            "AGENTS.md",
            "rules/overview.md",
            "rules/styling.md",
            "rules/npm.md",
          ].includes(relative)
        ) {
          expect(content, file).toContain(
            'import { cn } from "@asym/ui/lib/utils";',
          );
          expect(content, file).not.toContain("twMerge(");
          expect(content, file).not.toContain("export function cn(");
        }
      }
    }

    const again = syncComponents(root);
    expect(again.status, again.stdout + again.stderr).toBe(0);

    for (const [file, expected] of mirrored) {
      await expect(readFile(file, "utf-8")).resolves.toBe(expected);
    }
  });

  it("rejects raw components drift before canonical edits, mirror copies or manifests", async () => {
    const root = await componentsSyncFixture();

    for (const runtime of [".agents", ".cursor", ".claude"]) {
      const installed = path.join(root, runtime, "skills/components-build");
      await mkdir(installed, { recursive: true });
      await writeFile(
        path.join(installed, "README.md"),
        "Previously reviewed guidance.\n",
      );
    }

    const file = path.join(
      root,
      "docs/ai/skills/components-build/rules/composition.md",
    );

    await writeFile(
      file,
      (await readFile(file, "utf-8")).replace("asChild,", "asChild: true,"),
    );
    const before = await snapshotDocuments(root);
    const result = syncComponents(root);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("components-build");
    await expect(snapshotDocuments(root)).resolves.toEqual(before);
  });

  it("uses byte-exact upstream fixtures with independently recorded immutable source hashes", async () => {
    const manifest = JSON.parse(
      await readFile(path.join(fixtureRoot, "source-manifest.json"), "utf-8"),
    );

    for (const [name, entry] of Object.entries(manifest.files) as [
      string,
      { rawSkillHash: string },
    ][]) {
      expect(
        createHash("sha256")
          .update(await readFile(path.join(fixtureRoot, name, "SKILL.md.raw")))
          .digest("hex"),
        name,
      ).toBe(entry.rawSkillHash);
    }
  });

  it("refreshes all twelve raw Emil trees, preserves complete animate guidance and one existing Sonner host", async () => {
    const root = await fixture(emil);
    const result = refresh(root, "emilkowalski/skills");
    expect(result.status, result.stdout + result.stderr).toBe(0);

    const read = (name: string, file = "SKILL.md") =>
      readFile(path.join(root, "docs/ai/skills", name, file), "utf-8");

    const animate = await read("animate");
    expect(animate).toContain("reuse");
    expect(animate).toContain("@asym/ui");
    expect(animate).toContain("Hand-rolling those is how you end up");
    expect(animate).toContain(
      "unless the user explicitly asked which library to use",
    );
    expect(animate).not.toContain("stop and invoke");
    expect(animate).not.toContain("## Initial Response");
    expect(animate).toContain(
      "If a task or question is already present, continue its workflow immediately.",
    );
    const sonner = await read("ask-sonner");
    expect(sonner).toContain(
      'import { Toaster } from "@asym/ui/components/shadcn/sonner"',
    );
    expect(sonner).toContain("do not add another");
    await expect(read("ask-sonner", "API.md")).resolves.toContain(
      "toast.getToasts()",
    );
    expect(sonner).not.toContain("Mount one at the root.");
    // Compare every reviewed Markdown companion with the independently adapted
    // installed baseline, ignoring formatter whitespace only.
    const diffs: string[] = [];

    for (const name of emil) {
      for (const entry of await readdir(path.join(fixtureRoot, name))) {
        if (!entry.endsWith(".md.raw")) {
          continue;
        }

        const file = entry.replace(/\.raw$/u, "");
        const actual = await read(name, file);

        const expected = await readFile(
          path.join(repo, "docs/ai/skills", name, file),
          "utf-8",
        );

        if (
          actual.replaceAll(/\s+/gu, " ").trim() !==
          expected.replaceAll(/\s+/gu, " ").trim()
        ) {
          diffs.push(name + "/" + file);
          await writeFile(
            path.join(repo, ".tmp", "managed-roundtrip-" + name + "-" + file),
            actual,
          );
        }
      }
    }

    expect(
      diffs,
      "raw refresh lost a reviewed compatibility correction; output in .tmp/managed-roundtrip-*",
    ).toEqual([]);
    const before = animate;
    const again = refresh(root, "emilkowalski/skills");
    expect(again.status, again.stdout + again.stderr).toBe(0);
    await expect(read("animate")).resolves.toBe(before);
  });

  it("refreshes the raw current router without routes to uninstalled successors or a damaged prototype detour", async () => {
    const root = await fixture(["ask-matt"]);
    const result = refresh(root, "mattpocock/skills");
    expect(result.status, result.stdout + result.stderr).toBe(0);

    const text = await readFile(
      path.join(root, "docs/ai/skills/ask-matt/SKILL.md"),
      "utf-8",
    );

    for (const name of ["to-questionnaire", "wait-what", "GLOSSARY.md"]) {
      expect(text).not.toContain(name);
    }

    for (const installed of [
      "implement-spec",
      "/pr" + String.fromCharCode(96),
      "/retro",
    ]) {
      expect(text).toContain(installed);
    }

    await expect(
      readFile(
        path.join(root, "docs/ai/skills/ask-matt/references/LICENSE.md"),
        "utf-8",
      ),
    ).resolves.toBe(
      await readFile(
        path.join(repo, "docs/ai/skills/ask-matt/references/LICENSE.md"),
        "utf-8",
      ),
    );

    const detour = text.slice(
      text.indexOf("2. **Branch"),
      text.indexOf("3. **Branch"),
    );

    expect(detour.match(/^   - /gmu)).toHaveLength(3);
    expect(detour).not.toContain("resolving-merge-conflicts");
    expect(text.slice(text.indexOf("## Standalone"))).toContain(
      "resolving-merge-conflicts",
    );
    expect(text).toContain("CONTEXT.md");
  });

  it("accepts the folded taste v2 metadata under its stable explicit-only name and leaves the removed snapshot alone", async () => {
    const root = await fixture(["design-taste-frontend"]);
    await mkdir(path.join(root, "docs/ai/skills/redesign-existing-projects"), {
      recursive: true,
    });
    await writeFile(
      path.join(root, "docs/ai/skills/redesign-existing-projects/SKILL.md"),
      "snapshot untouched",
    );
    const result = refresh(root, "leonxlnx/taste-skill");
    expect(result.status, result.stdout + result.stderr).toBe(0);

    const text = await readFile(
      path.join(root, "docs/ai/skills/design-taste-frontend/SKILL.md"),
      "utf-8",
    );

    expect(text).toContain("disable-model-invocation: true");
    expect(text).toContain("# tasteskill v2");
    await expect(
      readFile(
        path.join(root, "docs/ai/skills/redesign-existing-projects/SKILL.md"),
        "utf-8",
      ),
    ).resolves.toBe("snapshot untouched");
  });

  it("restores Core TDD policy, project CONTEXT filenames, current icon tokens and authorized implementation steps", async () => {
    const root = await mkdtemp(path.join(repo, ".tmp/managed-helpers-test-"));
    roots.push(root);

    for (const name of [
      "tdd",
      "domain-modeling",
      "better-ui",
      "implement",
      "wizard",
    ]) {
      const target = path.join(root, name);
      await rawTree(name, target);
      await applyManagedSkillCompatibility(name, target);
      await applyManagedSkillCompatibility(name, target);
    }

    const read = (name: string, file = "SKILL.md") =>
      readFile(path.join(root, name, file), "utf-8");

    await expect(read("tdd")).resolves.toContain(
      "Do **not** invent an artificial RED test",
    );
    await expect(read("tdd")).resolves.toContain(
      "Established seams were used without blocking on user approval",
    );
    await expect(read("domain-modeling")).resolves.toContain("CONTEXT.md");
    await expect(
      read("domain-modeling", "GLOSSARY-FORMAT.md"),
    ).rejects.toMatchObject({ code: "ENOENT" });
    await expect(
      read("domain-modeling", "CONTEXT-FORMAT.md"),
    ).resolves.toContain("CONTEXT");
    await expect(read("better-ui", "icons.md")).resolves.not.toContain(
      "--icon-",
    );
    await expect(read("implement")).resolves.toContain(
      "when the task authorizes committing",
    );
    await expect(read("wizard")).resolves.toContain(
      "disable-model-invocation: true",
    );
    await expect(read("wizard", "agents/openai.yaml")).resolves.toContain(
      "allow_implicit_invocation: false",
    );
  });

  it("keeps the native wizard policy explicit-only when raw source is restored and synced", async () => {
    const root = await mkdtemp(path.join(repo, ".tmp/managed-wizard-test-"));
    roots.push(root);
    await mkdir(path.join(root, "scripts"), { recursive: true });
    await cp(
      path.join(repo, "scripts/sync-agent-skills.mjs"),
      path.join(root, "scripts/sync-agent-skills.mjs"),
    );
    await cp(path.join(repo, "scripts/lib"), path.join(root, "scripts/lib"), {
      recursive: true,
    });
    await cp(
      path.join(repo, "scripts/refresh-overlays"),
      path.join(root, "scripts/refresh-overlays"),
      { recursive: true },
    );
    await mkdir(path.join(root, "docs/ai/skills/fixture"), { recursive: true });
    await writeFile(
      path.join(root, "docs/ai/skills/fixture/SKILL.md"),
      "---\\nname: fixture\\ndescription: Fixture\\n---\\n",
    );
    await rawTree("wizard", path.join(root, ".agents/skills/wizard"));

    const result = spawnSync(
      process.execPath,
      ["scripts/sync-agent-skills.mjs"],
      { cwd: root, encoding: "utf-8" },
    );

    expect(result.status, result.stdout + result.stderr).toBe(0);

    for (const runtime of [".agents", ".cursor", ".claude"]) {
      const metadata = await readFile(
        path.join(root, runtime, "skills/wizard/agents/openai.yaml"),
        "utf-8",
      );

      expect(metadata).toContain("allow_implicit_invocation: false");
    }
  });

  it("restores the current shareable prototype tree and explicit native invocation policy", async () => {
    const root = await mkdtemp(path.join(repo, ".tmp/managed-prototype-test-"));
    roots.push(root);
    await rawTree("prototype", root);
    await applyManagedSkillCompatibility("prototype", root);
    await applyManagedSkillCompatibility("prototype", root);
    const entrypoint = await readFile(path.join(root, "SKILL.md"), "utf-8");
    expect(entrypoint).toContain("single shareable HTML file");
    expect(entrypoint).toContain("primary source");
    expect(entrypoint).toContain(
      "When branch and commit actions are authorized",
    );
    expect(entrypoint).toContain("disable-model-invocation: true");
    expect(entrypoint).not.toContain("tiny interactive terminal app");
    await expect(
      readFile(path.join(root, "LOGIC.md"), "utf-8"),
    ).resolves.toContain("self-contained HTML file");
    await expect(
      readFile(path.join(root, "UI.md"), "utf-8"),
    ).resolves.toContain("only when a new routed surface is included");
    await expect(
      readFile(path.join(root, "agents/openai.yaml"), "utf-8"),
    ).resolves.toContain("allow_implicit_invocation: false");
  });

  it("does not execute a vendor-provided formatter configuration", async () => {
    const root = await mkdtemp(path.join(repo, ".tmp/managed-formatter-test-"));
    roots.push(root);
    await rawTree("tdd", root);
    const marker = path.join(root, "VENDOR_CONFIG_EXECUTED");
    await writeFile(
      path.join(root, ".prettierrc.cjs"),
      'require("node:fs").writeFileSync(' +
        JSON.stringify(marker) +
        ', "bad"); module.exports = {};',
    );
    await writeFile(
      path.join(root, "vendor-plugin.cjs"),
      'require("node:fs").writeFileSync(' +
        JSON.stringify(marker) +
        ', "bad"); module.exports = {};',
    );
    await writeFile(
      path.join(root, "package.json"),
      JSON.stringify({
        prettier: { plugins: ["./vendor-plugin.cjs"] },
        scripts: {
          preinstall: "node vendor-plugin.cjs",
          test: "node vendor-plugin.cjs",
        },
      }),
    );
    const binary = Buffer.from([0, 255, 128, 13, 10, 1]);
    await writeFile(path.join(root, "opaque.bin"), binary);
    await applyManagedSkillCompatibility("tdd", root);
    await formatManagedSkillOutput("tdd", root);
    await expect(readFile(path.join(root, "opaque.bin"))).resolves.toEqual(
      binary,
    );
    await expect(readFile(marker)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("rejects mixed raw and Core copies of a reviewed instruction", async () => {
    const root = await mkdtemp(path.join(repo, ".tmp/managed-mixed-test-"));
    roots.push(root);
    await rawTree("implement", root);
    const skillPath = path.join(root, "SKILL.md");
    await writeFile(
      skillPath,
      (await readFile(skillPath, "utf-8")) +
        "\\nApply Core " +
        String.fromCharCode(96) +
        "tdd" +
        String.fromCharCode(96) +
        " at an established public seam. Ask only when material behavior or the seam is ambiguous.\\n",
    );
    await expect(
      applyManagedSkillCompatibility("implement", root),
    ).rejects.toThrow("Mixed upstream/Core managed guidance");
  });

  it("rejects current-source contract drift before a canonical group publication", async () => {
    const root = await fixture(["ask-matt"]);
    const canonical = path.join(root, "docs/ai/skills/ask-matt/SKILL.md");
    const before = await readFile(canonical, "utf-8");
    const source = path.join(root, ".agents/skills/ask-matt/SKILL.md");
    await writeFile(
      source,
      (await readFile(source, "utf-8")).replace(
        "- **`/wizard`** is for the steps only a **human** can take:",
        "- **`/wizard`** unexpected upstream credential policy:",
      ),
    );
    const result = refresh(root, "mattpocock/skills");
    expect(result.status).not.toBe(0);
    await expect(readFile(canonical, "utf-8")).resolves.toBe(before);
  });
});
