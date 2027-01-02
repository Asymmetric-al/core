import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";
import { z } from "zod";

import {
  collectOverrideInventoryFindings,
  judgeOverrideInventory,
} from "../../../scripts/verify/cms-override-inventory.mjs";

const inventoryFailures = z.array(
  z.object({
    line: z.number().int(),
    rule: z.string(),
    message: z.string(),
  }),
);

const judge = (file: string, source: string) =>
  inventoryFailures.parse(
    judgeOverrideInventory(collectOverrideInventoryFindings(file, source), {
      reportStale: false,
    }),
  );

describe("test 13: the CMS override inventory gate (plan 6.3, WP6 part 2b)", () => {
  it("restricts history SQL to the service port", () => {
    const code = "import { protectDraft } from './page-history-port';";
    expect(judge("apps/admin/src/cms/ports/unlisted.ts", code)).toMatchObject([
      { rule: "page-history-port-import" },
    ]);
    expect(judge("apps/admin/src/cms/ports/service-port.ts", code)).toEqual([]);
  });

  it("fails a planted overrideAccess: true outside the service port", () => {
    const failures = judge(
      "apps/admin/src/cms/planted.ts",
      "export const read = (payload) => payload.find({ collection: 'pages', overrideAccess: true });\n",
    );

    expect(failures.map((failure) => [failure.line, failure.rule])).toEqual([
      [1, "payload-local-api"],
      [1, "override-access-true"],
    ]);
  });

  it.each([
    "payload.db.find({ collection: 'pages' })",
    "req.payload.db.create({ collection: 'pages', data: {} })",
    "const { db } = req; void req.payload['db'].updateOne({})",
    "const raw = payload.db; void raw",
  ])("fails a planted direct payload.db use: %s", (code) => {
    const failures = judge("packages/api/src/planted.ts", `${code};\n`);
    expect(failures.map((failure) => failure.rule)).toEqual(["payload-db"]);
  });

  it("allows both in the service port, and passes code that names them only in comments or strings", () => {
    expect(
      judge(
        "apps/admin/src/cms/ports/service-port.ts",
        "payload.find({ overrideAccess: true }); payload.db.find({});\n",
      ),
    ).toEqual([]);
    expect(
      judge(
        "apps/admin/src/cms/ports/actor-port.ts",
        "// req.payload.db.create and overrideAccess: true\nconst text = 'overrideAccess: true';\npayload.find({ overrideAccess: false });\n",
      ),
    ).toEqual([]);
  });

  it("allows the lock-access read once in document-locks.ts, and fails a second one", () => {
    const one =
      "req.payload.db.find({ collection: 'payload-locked-documents' });\n";

    expect(judge("apps/admin/src/cms/document-locks.ts", one)).toEqual([]);
    const failures = judge("apps/admin/src/cms/document-locks.ts", one + one);
    expect(failures).toHaveLength(2);
    expect(failures[0]?.message).toMatch(/listed 1, found 2/);
  });

  it("allows the queue of the saves to name the adapter once, and fails a read there", () => {
    const place = "const places = payload.db[PLACES];\n";
    const file = "apps/admin/src/cms/payload-save-queue.ts";
    expect(judge(file, place)).toEqual([]);
    const failures = judge(file, `${place}payload.db.find({});\n`);
    expect(failures[0]?.message).toMatch(/listed 1, found 2/);
  });

  it("allows the qualification lock and rejects a fifth direct database site", () => {
    const file = "scripts/cms/lib/payload-qualification-body.mjs";
    const source = readFileSync(path.resolve(file), "utf-8");
    expect(judge(file, source)).toEqual([]);
    const extra = judge(file, `${source}\npayload.db.find({});`);
    expect(extra[0]?.message).toMatch(/listed 4, found 5/);
  });

  it("fails an unlisted CMS script that overrides access instead of using the service port", () => {
    const failures = judge(
      "scripts/cms/planted.mjs",
      "await payload.create({ collection: 'pages', data: {}, overrideAccess: true });\n",
    );

    expect(failures.map((failure) => failure.rule)).toEqual([
      "payload-local-api",
      "override-access-true",
    ]);
  });
});

describe("F2: the gate refuses every way to pass the override that is not the literal false, and unlisted imports of the service port", () => {
  const rules = (file: string, source: string) =>
    judge(file, source).map((failure) => failure.rule);

  const planted = "apps/admin/src/cms/ports/actor-port.ts";

  it.each([
    ["a negation", "payload.find({ overrideAccess: !asActor });"],
    ["a variable", "payload.find({ overrideAccess: flag });"],
    ["a call", "payload.find({ overrideAccess: decide() });"],
    ["a conditional", "payload.find({ overrideAccess: a ? true : false });"],
  ])("refuses a value that is %s", (_label, code) => {
    expect(rules(planted, `${code}\n`)).toEqual(["override-access-value"]);
  });

  it("refuses the shorthand { overrideAccess }", () => {
    expect(
      rules(
        planted,
        "const overrideAccess = true;\npayload.find({ overrideAccess });\n",
      ),
    ).toEqual(["override-access-value"]);
  });

  it.each([
    ["a string key", 'payload.find({ ["overrideAccess"]: true });'],
    ["a concatenated key", 'payload.find({ ["override" + "Access"]: true });'],
    ["a template key", "payload.find({ [`overrideAccess`]: true });"],
  ])("refuses a computed key: %s", (_label, code) => {
    expect(rules(planted, `${code}\n`)).toEqual(["override-access-true"]);
  });

  it("refuses a computed key whose name the syntax tree cannot tell", () => {
    expect(rules(planted, "payload.find({ [key]: true });\n")).toEqual([
      "override-access-computed-key",
    ]);
  });

  it("refuses a spread of an object the same file gives the key", () => {
    expect(
      rules(
        planted,
        "const options = { overrideAccess: false };\npayload.find({ ...options, collection: 'pages' });\n",
      ),
    ).toEqual(["override-access-spread"]);
  });

  it("refuses an assignment of the key that is not the literal false", () => {
    expect(rules(planted, "options.overrideAccess = true;\n")).toEqual([
      "override-access-value",
    ]);
    expect(rules(planted, "options.overrideAccess = false;\n")).toEqual([]);
  });

  it.each([
    ["a static import", 'import { serviceFind } from "../ports/service-port";'],
    [
      "an import with its extension",
      'import { serviceFind } from "./ports/service-port.ts";',
    ],
    ["a re-export", 'export { serviceFind } from "../ports/service-port";'],
    ["a dynamic import", 'const port = await import("../ports/service-port");'],
    ["a require", 'const port = require("../ports/service-port");'],
  ])("refuses %s of the service port by an unlisted module", (_label, code) => {
    expect(rules(planted, `${code}\n`)).toEqual(["service-port-import"]);
  });

  it("allows a type-only import and a listed caller", () => {
    expect(
      rules(
        planted,
        'import type { PrincipalLinkRow } from "../ports/service-port";\n',
      ),
    ).toEqual([]);
    expect(
      rules(
        "apps/admin/src/cms/auth/supabase-strategy.ts",
        'import { ensurePrincipalLink } from "../ports/service-port";\n',
      ),
    ).toEqual([]);
  });

  it("still allows the literal false and a mention in a string", () => {
    expect(
      rules(
        planted,
        "payload.find({ overrideAccess: false });\nconst text = 'overrideAccess: !x';\n",
      ),
    ).toEqual([]);
  });
});

describe("#2839 item 1 (WP6 rest, pull request 2): what the gate missed", () => {
  const rules = (file: string, source: string) =>
    judge(file, source).map((failure) => failure.rule);

  it.each([
    ["a static import", 'import { serviceFind } from "./service-port";'],
    [
      "an import with its extension",
      'import * as port from "./service-port.ts";',
    ],
    ["a re-export", 'export { serviceFind } from "./service-port";'],
    ["a dynamic import", 'const port = await import("./service-port");'],
  ])(
    "refuses %s of the service port by its sibling in ports/",
    (_label, code) => {
      expect(
        rules("apps/admin/src/cms/ports/actor-port.ts", `${code}\n`),
      ).toEqual(["service-port-import"]);
    },
  );

  it("refuses a relative import that climbs back into ports/ from elsewhere", () => {
    expect(
      rules(
        "apps/admin/src/cms/tenancy/planted.ts",
        'import { serviceFind } from "../ports/./service-port";\n',
      ),
    ).toEqual(["service-port-import"]);
    expect(
      rules(
        "apps/admin/src/cms/planted.ts",
        'import { serviceFind } from "./tenancy/../ports/service-port";\n',
      ),
    ).toEqual(["service-port-import"]);
  });

  it("leaves another module named service-port alone when it is not the port", () => {
    expect(
      rules(
        "apps/admin/src/cms/planted.ts",
        'import { x } from "./service-port";\n',
      ),
    ).toEqual([]);
  });

  it.each(["renameFile", "validate", "validateGlobal"])(
    "refuses a computed key in payload.%s's options",
    (method) => {
      expect(
        rules(
          "apps/admin/src/cms/ports/actor-port.ts",
          `payload.${method}({ collection: 'media', [key]: true });\n`,
        ),
      ).toEqual(["override-access-computed-key"]);
    },
  );

  it.each(["run", "runByID", "cancel", "cancelByID"])(
    "refuses a computed key in payload.jobs.%s's options, a job method that takes overrideAccess (fix round F7)",
    (method) => {
      expect(
        rules(
          "apps/admin/src/cms/ports/actor-port.ts",
          `await payload.jobs.${method}({ queue: 'default', [key]: true });\n`,
        ),
      ).toEqual(["override-access-computed-key"]);
    },
  );

  it("refuses a computed key in payload.jobs.queue's options", () => {
    expect(
      rules(
        "apps/admin/src/cms/ports/actor-port.ts",
        "await payload.jobs.queue({ task: 'schedulePublish', [key]: true });\n",
      ),
    ).toEqual(["override-access-computed-key"]);
  });

  it.each([
    [
      "a concatenated",
      'const port = await import("../ports/" + "service-port");',
    ],
    [
      "a template",
      `const port = await import(\`../ports/\${"service-port"}\`);`,
    ],
    [
      "a concatenated required",
      'const port = require("../ports/service" + "-port");',
    ],
  ])("refuses %s service-port specifier", (_label, code) => {
    expect(rules("apps/admin/src/cms/planted.ts", `${code}\n`)).toEqual([
      "service-port-import",
    ]);
  });

  it("states its limits in cms-runtime.md", () => {
    const doc = readFileSync(
      path.join(process.cwd(), "docs/guides/architecture/cms-runtime.md"),
      "utf-8",
    );

    const section = doc.slice(
      doc.indexOf("### What the override gate cannot see"),
    );

    expect(section.length).toBeGreaterThan(0);

    for (const limit of [
      "options passed through parameters or helpers",
      "port functions passed on as values",
      "computed keys outside a Local API call",
      "computed import paths",
    ]) {
      expect(section).toContain(limit);
    }
  });
});

describe("Web Studio Local API", () => {
  it.each([
    "req.payload.find({ collection: 'pages', overrideAccess: false })",
    "payload['findVersionByID'](options)",
    "const store = req.payload; store.count(options)",
    "const { update } = payload; update(options)",
    "payload.jobs.queue(options)",
  ])("requires the actor port even with access enabled for %s", (source) => {
    expect(judge("apps/admin/src/cms/list.ts", source)).toContainEqual(
      expect.objectContaining({ rule: "payload-local-api" }),
    );
    expect(judge("apps/admin/src/cms/ports/actor-port.ts", source)).toEqual([]);
  });
});

describe("Web Studio service purposes", () => {
  it.each([
    'import {serviceFind} from "../ports/fixture-port"',
    'export * from "@/src/cms/ports/fixture-port.ts"',
    'const store = await import("../ports/"+"fixture-port")',
    'const store = require("../ports/fixture-port")',
    'import {serviceContext} from "../ports/service-context"',
    'import {registerMediaRecord} from "../ports/service-port"',
    'import * as all from "../ports/service-port"',
  ])(
    "keeps the sign-in strategy within its single registration for %s",
    (source) => {
      expect(
        judge("apps/admin/src/cms/auth/supabase-strategy.ts", source),
      ).toHaveLength(1);
    },
  );
});
