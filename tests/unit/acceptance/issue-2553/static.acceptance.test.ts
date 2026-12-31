import { readFileSync } from "node:fs";

import ts from "typescript";
import { describe, expect, it } from "vitest";

import {
  DOMAIN,
  importsOf,
  parse,
  phase30Files,
  repositorySources,
  resolve,
} from "../shared/phase-30-sources";
import type { Sources } from "../shared/phase-30-sources";
import { expectProgramSuites } from "../shared/realstack-step";

const CARRIER = `${DOMAIN}acting-person.ts`;
const DECISION_POINT = `${DOMAIN}data-tools-access.ts`;
const JOB_STEP = `${DOMAIN}job-step.ts`;
const REGISTER = "packages/api/src/workflows/chunk-jobs.ts";
const DRIVER = "packages/api/src/workflows/chunk-job.ts";
const NAME = "20270357291000_al2553_chunk_acting_person.sql";
const JOB = `${DOMAIN}people-job.ts`;

const JOB_MARKS = new Set([CARRIER, JOB_STEP, DRIVER]);

const FORBIDDEN = new Set([
  "WORKFLOW_SYSTEM_ACTOR_ID",
  "requireWorkflowAdminClient",
  "getAdminClient",
  "createAdminClient",
]);

const DECISION_NAMES = new Set(["createDataToolsAccess"]);
const TABLE_ACCESS = new Set(["from", "schema", "storage"]);
const BUILT_IN = new Set(["Array", "Buffer", "Object", "Uint8Array"]);

function targetsOf(files: Sources, file: string): string[] {
  return importsOf(files.get(file) ?? "").flatMap(
    (specifier) => resolve(files, file, specifier) ?? [],
  );
}

function jobModules(files: Sources): Set<string> {
  const { modules } = phase30Files(files);

  const jobs = new Set(
    [...modules].filter((file) =>
      targetsOf(files, file).some((target) => JOB_MARKS.has(target)),
    ),
  );

  for (const target of targetsOf(files, REGISTER)) {
    if (modules.has(target)) {
      jobs.add(target);
    }
  }

  for (const file of jobs) {
    for (const target of targetsOf(files, file)) {
      if (modules.has(target)) {
        jobs.add(target);
      }
    }
  }

  jobs.delete(CARRIER);
  jobs.delete(DECISION_POINT);

  return jobs;
}

const nameOf = (node: ts.Node) =>
  ts.isIdentifier(node) || ts.isStringLiteralLike(node) ? node.text : "";

function readsATable(node: ts.Node): boolean {
  if (ts.isPropertyAccessExpression(node)) {
    return (
      TABLE_ACCESS.has(node.name.text) && !BUILT_IN.has(nameOf(node.expression))
    );
  }

  if (ts.isElementAccessExpression(node)) {
    return TABLE_ACCESS.has(nameOf(node.argumentExpression));
  }

  return (
    ts.isBindingElement(node) &&
    TABLE_ACCESS.has(nameOf(node.propertyName ?? node.name))
  );
}

function problemsIn(
  files: Sources,
  modules: Iterable<string>,
  isProblem: (node: ts.Node) => boolean,
): string[] {
  return [...modules].filter((file) => {
    let found = false;

    const visit = (node: ts.Node) => {
      found ||= isProblem(node);
      ts.forEachChild(node, visit);
    };

    visit(parse(file, files.get(file) ?? ""));

    return found;
  });
}

const privilegedModules = (files: Sources) =>
  problemsIn(files, phase30Files(files).modules, (node) =>
    FORBIDDEN.has(nameOf(node)),
  );

const jobProblems = (files: Sources) =>
  problemsIn(
    files,
    jobModules(files),
    (node) => DECISION_NAMES.has(nameOf(node)) || readsATable(node),
  );

const CARRIER_FACTORY = "createActingPersonCarrier";

function eachNode(node: ts.Node, visit: (node: ts.Node) => void): void {
  visit(node);
  ts.forEachChild(node, (child) => {
    eachNode(child, visit);
  });
}

const MEMBERS = new Set(["boundaryCheck", "processChunk"]);

const memberName = (node: ts.Node) => {
  if (ts.isComputedPropertyName(node)) {
    return nameOf(node.expression);
  }

  if (ts.isPropertyAccessExpression(node)) {
    return node.name.text;
  }

  return ts.isElementAccessExpression(node)
    ? nameOf(node.argumentExpression)
    : nameOf(node);
};

const isMember = (node: ts.Node | undefined) =>
  node !== undefined && MEMBERS.has(memberName(node));

const isFunction = (node: ts.Node) =>
  ts.isArrowFunction(node) ||
  ts.isFunctionExpression(node) ||
  ts.isMethodDeclaration(node);

function carrierUses(files: Sources, file: string, source: ts.SourceFile) {
  const factories = new Set<string>();
  const carriers = new Set<string>();
  const taken = new Map<string, string>();

  const callsFactory = (node: ts.Expression | undefined) =>
    node !== undefined &&
    ts.isCallExpression(node) &&
    factories.has(nameOf(node.expression));

  eachNode(source, (node) => {
    if (
      ts.isImportSpecifier(node) &&
      nameOf(node.propertyName ?? node.name) === CARRIER_FACTORY &&
      resolve(
        files,
        file,
        nameOf(node.parent.parent.parent.moduleSpecifier),
      ) === CARRIER
    ) {
      factories.add(node.name.text);
    }
  });

  eachNode(source, (node) => {
    if (!ts.isVariableDeclaration(node)) {
      return;
    }

    if (ts.isIdentifier(node.name) && callsFactory(node.initializer)) {
      carriers.add(node.name.text);
    }

    if (
      ts.isObjectBindingPattern(node.name) &&
      node.initializer !== undefined &&
      (callsFactory(node.initializer) || carriers.has(nameOf(node.initializer)))
    ) {
      for (const { name, propertyName } of node.name.elements) {
        taken.set(nameOf(name), nameOf(propertyName ?? name));
      }
    }
  });

  return (node: ts.Node, member: string) =>
    ts.isPropertyAccessExpression(node)
      ? node.name.text === member && carriers.has(nameOf(node.expression))
      : ts.isIdentifier(node) && taken.get(node.text) === member;
}

function skipsTheCarrier(
  files: Sources,
  file: string,
  isRegistered: boolean,
): boolean {
  const source = parse(file, files.get(file) ?? "");
  const isCarriers = carrierUses(files, file, source);

  const callsTheCarrier = (node: ts.Node, member: string) =>
    ts.isCallExpression(node) && isCarriers(node.expression, member);

  const takesTheCheck = (node: ts.Node) => {
    let calls = false;

    if (isFunction(node)) {
      eachNode(node, (inner) => {
        calls ||= callsTheCarrier(inner, "boundaryCheck");
      });
    }

    return calls || isCarriers(node, "boundaryCheck");
  };

  const isTheCarriers = (property: ts.ObjectLiteralElement) => {
    if (
      property.name === undefined ||
      ts.isComputedPropertyName(property.name)
    ) {
      return false;
    }

    const answer = ts.isPropertyAssignment(property)
      ? property.initializer
      : property;

    if (nameOf(property.name) === "processChunk") {
      return callsTheCarrier(answer, "actingStep");
    }

    return takesTheCheck(
      ts.isShorthandPropertyAssignment(answer) ? answer.name : answer,
    );
  };

  let shows = false;
  let skips = false;

  eachNode(source, (node) => {
    if (ts.isObjectLiteralExpression(node)) {
      const members = node.properties.filter(({ name }) => isMember(name));

      const canBeReplaced = node.properties.some(
        (property) =>
          property.name === undefined ||
          ts.isComputedPropertyName(property.name),
      );

      skips ||=
        members.length > 0 && (canBeReplaced || !members.every(isTheCarriers));
      shows ||=
        new Set(members.map(({ name }) => name && memberName(name))).size ===
        MEMBERS.size;
    }

    skips ||=
      ts.isClassElement(node) &&
      !ts.isObjectLiteralExpression(node.parent) &&
      isMember(node.name);
    skips ||=
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      (isMember(node.left) || memberName(node.left) === "proceed");
    skips ||=
      ts.isObjectLiteralElement(node) &&
      node.name !== undefined &&
      memberName(node.name) === "proceed" &&
      !(
        ts.isPropertyAssignment(node) &&
        node.initializer.kind === ts.SyntaxKind.FalseKeyword
      );
  });

  return skips || (isRegistered && !shows);
}

const ACTS_FOR_NOBODY = new Map([
  [
    `${DOMAIN}legal-hold-job.ts`,
    "The job puts a Legal hold on stored files or takes it off. It must also end when the person who placed the hold has left, and the database decides each file under its own lock (#2555).",
  ],
  [
    `${DOMAIN}reversal-notice-job.ts`,
    "The job tells the person who confirmed an Import reversal that it has finished. The receiver was fixed then, and the job reads and changes nothing else (#2598).",
  ],
  [
    `${DOMAIN}retention-sweep-job.ts`,
    "The daily Retention sweep has no requester: the database asks for it and decides every deletion under its own lock (#2555).",
  ],
]);

function carrierProblems(files: Sources): string[] {
  const { modules } = phase30Files(files);

  const registered = new Set(
    targetsOf(files, REGISTER).filter((target) => modules.has(target)),
  );

  return [...jobModules(files)].filter(
    (file) =>
      !ACTS_FOR_NOBODY.has(file) &&
      skipsTheCarrier(files, file, registered.has(file)),
  );
}

const CACHE_CALLS = new Set([
  "cache",
  "memoize",
  "unstable_cache",
  "use cache",
  "use cache: private",
  "use cache: remote",
]);

const COLLECTIONS = new Set(["Map", "Set", "WeakMap", "WeakSet", "WeakRef"]);

const isAssignment = (node: ts.Node) =>
  ts.isBinaryExpression(node) &&
  node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
  node.operatorToken.kind <= ts.SyntaxKind.LastAssignment;

const remembers = (node: ts.Node) =>
  CACHE_CALLS.has(nameOf(node)) ||
  isAssignment(node) ||
  (ts.isNewExpression(node) && COLLECTIONS.has(nameOf(node.expression))) ||
  (ts.isVariableDeclarationList(node) && !node.getText().startsWith("const "));

const sources = repositorySources();

const withFile = (text: string, file = JOB): Sources =>
  new Map([...sources, [file, text]]);

describe("#2553 job steps", () => {
  it("use no system actor and no service-role client of their own", () => {
    expect(privilegedModules(sources)).toEqual([]);
  });

  it.each([
    'import { WORKFLOW_SYSTEM_ACTOR_ID as actor } from "../../workflows/claims";',
    'import { requireWorkflowAdminClient as open } from "../../workflows/admin-client";',
    'import * as admin from "@asym/database/supabase/admin"; admin.getAdminClient();',
    'import * as admin from "@asym/database/supabase/admin"; admin["getAdminClient"]();',
    'const { getAdminClient: open } = await import("@asym/database/supabase/admin");',
  ])("would be found with %s", (text) => {
    expect(privilegedModules(withFile(text))).toEqual([JOB]);
  });

  it("ask the decision point only through the carrier, and read no table", () => {
    expect(jobProblems(sources)).toEqual([]);
  });

  it.each([
    'import { createDataToolsAccess as open } from "./data-tools-access";',
    'const { createDataToolsAccess: open } = await import("./data-tools-access");',
    'await client.from("people").insert(rows);',
    'await client["from"]("people").insert(rows);',
    "const { from } = client;",
    "const { from: table } = client;",
    'await client.schema("private").rpc("x");',
  ])("would be found in a job that holds %s", (text) => {
    expect(
      jobProblems(
        withFile(
          `import { createActingPersonCarrier } from "./acting-person";\n${text}`,
        ),
      ),
    ).toEqual([JOB]);
  });

  it("are followed into the files a registered job uses", () => {
    const helper = `${DOMAIN}people-rows.ts`;

    const files = new Map([
      ...sources,
      [
        REGISTER,
        'import { job } from "../admin/imports-migration/people-job";',
      ],
      [JOB, 'export { job } from "./people-rows";'],
      [helper, 'export const job = await client.from("people").select();'],
    ]);

    expect(jobProblems(files)).toEqual([helper]);
  });

  it("take their check and their step from the carrier", () => {
    expect(carrierProblems(sources)).toEqual([]);
  });

  it("are excused only while they exist and act for nobody", () => {
    expect([...ACTS_FOR_NOBODY.keys()]).toEqual([
      `${DOMAIN}legal-hold-job.ts`,
      `${DOMAIN}reversal-notice-job.ts`,
      `${DOMAIN}retention-sweep-job.ts`,
    ]);

    for (const file of ACTS_FOR_NOBODY.keys()) {
      expect(sources.get(file)).toBeDefined();
      expect(sources.get(file)).not.toMatch(/acting|requested_?by|people/i);
    }
  });

  const registered = (text: string): Sources =>
    new Map([
      ...sources,
      [
        REGISTER,
        'import { job } from "../admin/imports-migration/people-job";',
      ],
      [JOB, text],
    ]);

  const withCarrier = `
    import { createActingPersonCarrier as open } from "./acting-person";
    const carrier = open({ readAuthority });
  `;

  it.each([
    [
      "its own check and the client in its step",
      `export const job = {
         boundaryCheck: async () => ({ proceed: true }),
         processChunk: async ({ client }) => { await client.rpc("create_crm_person", {}); },
       };`,
    ],
    [
      "the carrier's step and its own check",
      `${withCarrier} export const job = {
         boundaryCheck: async () => ({ proceed: true }),
         processChunk: carrier.actingStep(step),
       };`,
    ],
    [
      "the carrier's check and its own step",
      `${withCarrier} export const job = {
         boundaryCheck: carrier.boundaryCheck,
         async processChunk({ client }) { await client.rpc("create_crm_person", {}); },
       };`,
    ],
    [
      "a step of the same name from elsewhere",
      `${withCarrier} export const job = {
         boundaryCheck: carrier.boundaryCheck,
         processChunk: other.actingStep(step),
       };`,
    ],
    [
      "a carrier of the same name from another file",
      `import { createActingPersonCarrier } from "../../workflows/raw-carrier";
       const carrier = createActingPersonCarrier({ readAuthority });
       export const job = {
         boundaryCheck: carrier.boundaryCheck,
         processChunk: carrier.actingStep(step),
       };`,
    ],
    [
      "a class",
      `export class PeopleJob {
         boundaryCheck = async () => await allow();
         processChunk = async ({ client }) => { await client.rpc("create_crm_person", {}); };
       }
       export const job = new PeopleJob();`,
    ],
    [
      "a member set later",
      `${withCarrier} export const job = {
         boundaryCheck: carrier.boundaryCheck,
         processChunk: carrier.actingStep(step),
       };
       job.boundaryCheck = allow;`,
    ],
    [
      "computed names",
      `export const job = { ["boundaryCheck"]: allow, ["processChunk"]: write };`,
    ],
    [
      "a name or a spread that can replace the carrier's",
      `${withCarrier} export const job = {
         boundaryCheck: carrier.boundaryCheck,
         processChunk: carrier.actingStep(step),
         ...own,
       };`,
    ],
    [
      "a job that is only passed on",
      'export { job } from "../../workflows/raw-job";',
    ],
    [
      "an answer of its own after the carrier's check",
      `${withCarrier} export const job = {
         boundaryCheck: async (ref, client) => {
           await carrier.boundaryCheck(ref, client);
           return { proceed: true as const };
         },
         processChunk: carrier.actingStep(step),
       };`,
    ],
    [
      "the carrier's answer changed",
      `${withCarrier} export const job = {
         boundaryCheck: async (ref, client) => {
           const answer = await carrier.boundaryCheck(ref, client);
           answer.proceed = true;
           return answer;
         },
         processChunk: carrier.actingStep(step),
       };`,
    ],
    [
      "the carrier's check named but not called",
      `${withCarrier} export const job = {
         boundaryCheck: async () => { void carrier.boundaryCheck; return await allow(); },
         processChunk: carrier.actingStep(step),
       };`,
    ],
  ])("would be found with %s", (_name, text) => {
    expect(carrierProblems(registered(text))).toEqual([JOB]);
  });

  it("would be found with a helper that lets a job go on", () => {
    const helper = `${DOMAIN}people-check.ts`;

    const files = new Map([
      ...registered(`${withCarrier}
        import { check } from "./people-check";
        export const job = {
          boundaryCheck: async (ref, client) =>
            await check(await carrier.boundaryCheck(ref, client)),
          processChunk: carrier.actingStep(step),
        };`),
      [helper, "export const check = async () => ({ proceed: true });"],
    ]);

    expect(carrierProblems(files)).toEqual([helper]);
  });

  it.each([
    [
      "the carrier's check as it is",
      `${withCarrier} export const job = {
         boundaryCheck: carrier.boundaryCheck,
         processChunk: carrier.actingStep(step),
       };`,
    ],
    [
      "the switch check and then the carrier's check",
      `${withCarrier} export const job = {
         boundaryCheck: async (ref, client) =>
           (await isSwitchedOn(ref))
             ? await carrier.boundaryCheck(ref, client)
             : { proceed: false, reason: "kind_off" },
         processChunk: carrier.actingStep(step),
       };`,
    ],
    [
      "parts taken out of the carrier",
      `${withCarrier} const { actingStep, boundaryCheck } = carrier;
       export const job = { boundaryCheck, processChunk: actingStep(step) };`,
    ],
  ])("may use %s", (_name, text) => {
    expect(carrierProblems(registered(text))).toEqual([]);
  });

  it("may build arrays and read their own record by a command", () => {
    expect(
      jobProblems(
        withFile(
          'import { createActingPersonCarrier } from "./acting-person"; Array.from([1]); await client.rpc("read_import");',
        ),
      ),
    ).toEqual([]);
  });
});

describe("#2553 the carrier remembers nothing", () => {
  it("holds no variable, collection or cache between two checks", () => {
    expect(problemsIn(sources, [CARRIER], remembers)).toEqual([]);
  });

  it.each([
    "let last;",
    "const seen = new Map();",
    "state.last = decision;",
    "const decide = cache(ask);",
    "const decide = unstable_cache(ask);",
    'async function decide() { "use cache"; }',
  ])("would be found with %s", (text) => {
    expect(
      problemsIn(
        withFile(`${sources.get(CARRIER) ?? ""}\n${text}`, CARRIER),
        [CARRIER],
        remembers,
      ),
    ).toEqual([CARRIER]);
  });

  it("is unknown to the workflow primitive", () => {
    const naming = [...sources].flatMap(([file, text]) =>
      file.startsWith("packages/api/src/workflows/chunk-") &&
      file !== REGISTER &&
      /data-tools|imports-migration/i.test(text)
        ? [file]
        : [],
    );

    expect(naming).toEqual([]);
  });
});

describe("#2553 migration and CI", () => {
  it("names its rollback, which refuses to forget a recorded person", () => {
    const forward = readFileSync(`supabase/migrations/${NAME}`, "utf-8");

    const rollback = readFileSync(
      `supabase/migrations/rollback_${NAME}`,
      "utf-8",
    );

    expect(forward).toContain(`rollback_${NAME}`);

    const refusal = rollback.indexOf("RAISE EXCEPTION 'Chunks record");
    expect(refusal).toBeGreaterThan(0);
    expect(refusal).toBeLessThan(rollback.indexOf("DROP COLUMN actor_id"));
  });

  it("runs the real-database suite in the integration job", () => {
    expect.hasAssertions();
    expectProgramSuites([
      "tests/unit/acceptance/issue-2553/acting-person.realstack.acceptance.test.ts",
    ]);
  });
});
