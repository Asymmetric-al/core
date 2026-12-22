import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { assert, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { repositoryGitEnvironment } from "../../../scripts/git/environment.mjs";
import {
  callArities,
  dynamicSqlSites,
  evaluate,
  RELEASE_12_RETIREMENT_LIST,
  scanRepository,
  scanText,
} from "../../../scripts/verify/wp5-column-references.mjs";

type Finding = { kind: string; line: number; table: string };

type Site = { constant: boolean; line: number };

const RETIRED_COLUMNS = [
  { column: "profile_id", table: "donors" },
  { column: "profile_id", table: "missionaries" },
  { column: "role", table: "profiles" },
  { column: "tenant_id", table: "profiles" },
];

const RETIRED_SIGNATURES = [
  { schema: "authz", name: "workspace_assignment", nargs: 2, defaults: 0 },
  { schema: "authz", name: "workspace_place_for_write", nargs: 2, defaults: 0 },
  {
    schema: "public",
    name: "atomic_update_missionary_with_audit",
    nargs: 6,
    defaults: 2,
  },
  { schema: "public", name: "missionary_directory", nargs: 3, defaults: 0 },
  { schema: "public", name: "missionary_own_record", nargs: 3, defaults: 0 },
  {
    schema: "public",
    name: "missionary_own_record_write",
    nargs: 4,
    defaults: 0,
  },
  {
    schema: "public",
    name: "missionary_workspace_activities",
    nargs: 3,
    defaults: 0,
  },
  {
    schema: "public",
    name: "missionary_workspace_activity_create",
    nargs: 7,
    defaults: 0,
  },
  {
    schema: "public",
    name: "missionary_workspace_donor_write",
    nargs: 4,
    defaults: 0,
  },
  {
    schema: "public",
    name: "missionary_workspace_follower_request_write",
    nargs: 6,
    defaults: 0,
  },
  {
    schema: "public",
    name: "missionary_workspace_follower_requests",
    nargs: 2,
    defaults: 0,
  },
  {
    schema: "public",
    name: "missionary_workspace_post_delete",
    nargs: 5,
    defaults: 0,
  },
  {
    schema: "public",
    name: "missionary_workspace_record",
    nargs: 2,
    defaults: 0,
  },
  {
    schema: "public",
    name: "missionary_workspace_record_write",
    nargs: 3,
    defaults: 0,
  },
  {
    schema: "public",
    name: "missionary_workspace_task_write",
    nargs: 5,
    defaults: 0,
  },
  {
    schema: "public",
    name: "missionary_workspace_tasks",
    nargs: 2,
    defaults: 0,
  },
];

const CATALOG = {
  donors: ["id", "tenant_id", "party_id", "profile_id", "missionary_id"],
  missionaries: ["id", "tenant_id", "party_id", "profile_id"],
  profiles: ["id", "email", "role", "tenant_id"],
  parties: ["id", "tenant_id", "display_name"],
};

const STATEMENT_LINE = 8;

const fn = (statement: string, options = "") =>
  [
    "CREATE OR REPLACE FUNCTION private.f(p uuid)",
    " RETURNS void",
    " LANGUAGE plpgsql",
    ` SET search_path TO ''${options}`,
    "AS $function$",
    "BEGIN",
    "  IF p IS NOT NULL THEN",
    `    ${statement}`,
    "  END IF;",
    "END",
    "$function$",
  ].join("\n");

const body = (statement: string) =>
  [
    "",
    "BEGIN",
    "  IF p IS NOT NULL THEN",
    `    ${statement}`,
    "  END IF;",
    "END",
    "",
  ].join("\n");

const findings = (
  text: string,
  columns: Record<string, string[]> | null = CATALOG,
) =>
  scanText("function.sql", text, { columns }).map(
    (finding: Finding) => `${finding.kind}@${finding.line} ${finding.table}`,
  );

const siteClass = (text: string) =>
  dynamicSqlSites(text).map(
    (site: Site) =>
      `${site.line} ${site.constant ? "constant" : "built from values"}`,
  );

const hex = (value: number, width: number) =>
  value.toString(16).padStart(width, "0");

type Escape = {
  form: string;
  prefix: "E" | "U&";
  uescape?: string;
  encode: (code: number) => string | null;
};

const E_FORMS: Escape[] = [
  {
    form: "octal \\ooo",
    prefix: "E",
    encode: (code) => `\\${code.toString(8).padStart(3, "0")}`,
  },
  { form: "hex \\xhh", prefix: "E", encode: (code) => `\\x${hex(code, 2)}` },
  {
    form: "hex \\xHH",
    prefix: "E",
    encode: (code) => `\\x${hex(code, 2).toUpperCase()}`,
  },
  { form: "\\uXXXX", prefix: "E", encode: (code) => `\\u${hex(code, 4)}` },
  {
    form: "\\UXXXXXXXX",
    prefix: "E",
    encode: (code) => `\\U${hex(code, 8).toUpperCase()}`,
  },
  {
    form: "\\c taken literally",
    prefix: "E",
    encode: (code) => {
      const char = String.fromCodePoint(code);

      return /[bfnrtuUx0-7]/.test(char) ? null : `\\${char}`;
    },
  },
];

const U_FORMS: Escape[] = [
  { form: "U& \\XXXX", prefix: "U&", encode: (code) => `\\${hex(code, 4)}` },
  {
    form: "U& \\+XXXXXX",
    prefix: "U&",
    encode: (code) => `\\+${hex(code, 6)}`,
  },
  {
    form: "U& UESCAPE '!' !XXXX",
    prefix: "U&",
    uescape: "!",
    encode: (code) => `!${hex(code, 4).toUpperCase()}`,
  },
  {
    form: "U& UESCAPE '!' !+XXXXXX",
    prefix: "U&",
    uescape: "!",
    encode: (code) => `!+${hex(code, 6)}`,
  },
];

const literal = (escape: Escape, content: string) =>
  `${escape.prefix}'${content}'${escape.uescape ? ` UESCAPE '${escape.uescape}'` : ""}`;

const identifier = (escape: Escape, content: string) =>
  `U&"${content}"${escape.uescape ? ` UESCAPE '${escape.uescape}'` : ""}`;

function codeUnitAt(text: string, index: number) {
  return text.charAt(index).codePointAt(0) ?? Number.NaN;
}

const spelled = (
  name: string,
  position: number,
  escape: Escape,
  shift: number,
) => {
  const encoded = escape.encode(codeUnitAt(name, position) + shift);

  return encoded === null
    ? null
    : `${name.slice(0, position)}${encoded}${name.slice(position + 1)}`;
};

type Variant = { label: string; text: string; table: string };

function escapedColumnReads(shift: number) {
  const execute: Variant[] = [];
  const statics: Variant[] = [];

  for (const { column, table } of RETIRED_COLUMNS) {
    for (let position = 0; position < column.length; position += 1) {
      for (const escape of [...E_FORMS, ...U_FORMS]) {
        const name = spelled(column, position, escape, shift);

        if (name === null) {
          continue;
        }

        const label = `${table}.${column}, ${escape.form} at ${position}`;
        execute.push(
          {
            label: `${label}, whole statement`,
            table,
            text: fn(
              `EXECUTE ${literal(escape, `SELECT ${name} FROM public.${table}`)};`,
            ),
          },
          {
            label: `${label}, format() argument`,
            table,
            text: fn(
              `EXECUTE format('SELECT %I FROM %I', ${literal(escape, name)}, '${table}');`,
            ),
          },
          {
            label: `${label}, concatenated operand`,
            table,
            text: fn(
              `EXECUTE 'SELECT ' || ${literal(escape, name)} || ' FROM public.${table}';`,
            ),
          },
        );

        if (escape.prefix === "U&") {
          statics.push(
            {
              label: `${label}, qualified identifier`,
              table,
              text: fn(
                `PERFORM d.${identifier(escape, name)} FROM public.${table} AS d;`,
              ),
            },
            {
              label: `${label}, bare identifier`,
              table,
              text: fn(
                `PERFORM ${identifier(escape, name)} FROM public.${table};`,
              ),
            },
          );
        }
      }
    }

    for (const first of E_FORMS) {
      for (const last of E_FORMS) {
        if (first === last) {
          continue;
        }

        const head = first.encode(codeUnitAt(column, 0) + shift);
        const tail = last.encode(codeUnitAt(column, column.length - 1) + shift);

        if (head === null || tail === null) {
          continue;
        }

        const name = `${head}${column.slice(1, -1)}${tail}`;
        execute.push({
          label: `${table}.${column}, ${first.form} first and ${last.form} last`,
          table,
          text: fn(`EXECUTE E'SELECT ${name} FROM public.${table}';`),
        });
      }
    }

    for (let split = 1; split < column.length; split += 1) {
      const e_form = E_FORMS[0];
      assert.isDefined(e_form);
      const rest = `${e_form.encode(codeUnitAt(column, split) + shift)}${column.slice(split + 1)}`;
      const u_form = U_FORMS[0];
      assert.isDefined(u_form);
      const unicodeRest = `${u_form.encode(codeUnitAt(column, split) + shift)}${column.slice(split + 1)}`;
      execute.push(
        {
          label: `${table}.${column}, E'' continued after ${split} characters, octal in the continuation`,
          table,
          text: fn(
            `EXECUTE E'SELECT ${column.slice(0, split)}'\n      '${rest} FROM public.${table}';`,
          ),
        },
        {
          label: `${table}.${column}, U&'' continued after ${split} characters, escape in the continuation`,
          table,
          text: fn(
            `EXECUTE U&'SELECT ${column.slice(0, split)}'\n      '${unicodeRest} FROM public.${table}';`,
          ),
        },
      );
    }
  }

  return { execute, statics };
}

const SEPARATORS = [
  { form: "octal \\ooo", text: "\\040" },
  { form: "octal \\oo", text: "\\40" },
  { form: "octal \\oo tab", text: "\\11" },
  { form: "hex \\xh", text: "\\x9" },
  { form: "hex \\xhh", text: "\\x20" },
  { form: "\\t", text: "\\t" },
  { form: "\\n", text: "\\n" },
  { form: "\\r", text: "\\r" },
  { form: "\\f", text: "\\f" },
  { form: "\\uXXXX", text: "\\u0020" },
  { form: "\\UXXXXXXXX", text: "\\U00000020" },
];

function separatedReads() {
  const variants: Variant[] = [];

  for (const { column, table } of RETIRED_COLUMNS) {
    for (const separator of SEPARATORS) {
      variants.push({
        label: `${table}.${column}, ${separator.form} between SELECT and the name`,
        table,
        text: fn(
          `EXECUTE E'SELECT${separator.text}${column} FROM public.${table}';`,
        ),
      });
    }

    variants.push({
      label: `${table}.${column}, octal \\o inside a string the statement compares`,
      table,
      text: fn(
        `EXECUTE E'SELECT ${column} FROM public.${table} WHERE ''\\7'' IS NOT NULL';`,
      ),
    });
  }

  return variants;
}

const UNSUPPORTED = [
  { form: "UTF-8 bytes as octal", text: "\\303\\251" },
  { form: "a byte above 0x7f as hex", text: "\\xe9" },
  { form: "a zero byte", text: "\\0" },
  { form: "\\u with three digits", text: "\\u123" },
  { form: "a lone high surrogate", text: "\\ud800" },
  { form: "a lone low surrogate", text: "\\U0000DC00" },
  { form: "a code point above U+10FFFF", text: "\\U00110000" },
];

function unsupportedReads() {
  const variants: Variant[] = [];

  for (const { column, table } of RETIRED_COLUMNS) {
    for (const escape of UNSUPPORTED) {
      variants.push(
        {
          label: `${table}.${column}, ${escape.form} beside the name`,
          table,
          text: fn(
            `EXECUTE E'SELECT ${column}${escape.text} FROM public.${table}';`,
          ),
        },
        {
          label: `${table}.${column}, ${escape.form} in a format() argument`,
          table,
          text: fn(
            `EXECUTE format('SELECT %I FROM %I', E'${column.slice(0, -1)}${escape.text}', '${table}');`,
          ),
        },
      );
    }

    variants.push(
      {
        label: `${table}.${column}, U& with an escape that is not hexadecimal`,
        table,
        text: fn(`EXECUTE U&'SELECT ${column}\\zz FROM public.${table}';`),
      },
      {
        label: `${table}.${column}, U& UESCAPE naming a hexadecimal digit`,
        table,
        text: fn(
          `EXECUTE U&'SELECT ${column} FROM public.${table}' UESCAPE 'a';`,
        ),
      },
      {
        label: `${table}.${column}, a plain literal with a backslash under standard_conforming_strings off`,
        table,
        text: fn(
          `EXECUTE 'SELECT ${column.slice(0, -1)}\\${codeUnitAt(
            column,
            column.length - 1,
          )
            .toString(8)
            .padStart(3, "0")} FROM public.${table}';`,
          " SET standard_conforming_strings TO 'off'",
        ),
      },
      {
        label: `${table}.${column}, an E'' literal continued by a prefixed literal, which Postgres refuses`,
        table,
        text: fn(
          `EXECUTE E'SELECT ${column}'\n      E' FROM public.${table}';`,
        ),
      },
    );
  }

  return variants;
}

function escapedCalls(shift: number) {
  const variants: {
    label: string;
    text: string;
    target: (typeof RETIRED_SIGNATURES)[number];
  }[] = [];

  for (const target of RETIRED_SIGNATURES) {
    const params = Array.from(
      { length: target.nargs },
      (_, index) => `$${index + 1}`,
    ).join(", ");

    const using = Array.from({ length: target.nargs }, () => "p").join(", ");

    for (let position = 0; position < target.name.length; position += 1) {
      for (const escape of [...E_FORMS, ...U_FORMS]) {
        const name = spelled(target.name, position, escape, shift);

        if (name === null) {
          continue;
        }

        const label = `${target.schema}.${target.name}, ${escape.form} at ${position}`;
        variants.push({
          label: `${label}, in EXECUTE text`,
          target,
          text: body(
            `EXECUTE ${literal(escape, `SELECT ${target.schema}.${name}(${params})`)} USING ${using};`,
          ),
        });

        if (escape.prefix === "U&") {
          variants.push({
            label: `${label}, a U&"" name in a direct call`,
            target,
            text: body(
              `PERFORM ${target.schema}.${identifier(escape, name)}(${using});`,
            ),
          });
        }
      }
    }
  }

  return variants;
}

const accepts = (
  target: (typeof RETIRED_SIGNATURES)[number],
  arity: number | null,
) =>
  arity === null ||
  (arity >= target.nargs - target.defaults && arity <= target.nargs);

describe("WP5 scanner, fail closed: an escape in EXECUTE text is decoded as Postgres decodes it, or the site is called built (review thread 4881722519)", () => {
  const readers = escapedColumnReads(0);
  const others = escapedColumnReads(1);
  const separated = separatedReads();
  const unsupported = unsupportedReads();
  const calls = escapedCalls(0);
  const otherCalls = escapedCalls(1);

  it('generates 1,131 EXECUTE column readers and 1,137 twins, 264 static U&"" readers and 264 twins, 48 separator readers, 72 unsupported escapes, and 6,580 escaped calls and 6,490 twins', () => {
    expect({
      readers: readers.execute.length,
      twins: others.execute.length,
      statics: readers.statics.length,
      staticTwins: others.statics.length,
      separated: separated.length,
      unsupported: unsupported.length,
      calls: calls.length,
      callTwins: otherCalls.length,
    }).toEqual({
      readers: 1131,
      twins: 1137,
      statics: 264,
      staticTwins: 264,
      separated: 48,
      unsupported: 72,
      calls: 6580,
      callTwins: 6490,
    });
  });

  it("reports the review's exact input and calls its site constant: format('SELECT %I FROM %I', E'profile\\137id', 'donors')", () => {
    const text = fn(
      "EXECUTE format('SELECT %I FROM %I', E'profile\\137id', 'donors');",
    );

    expect(findings(text)).toEqual([`dynamic-sql@${STATEMENT_LINE} donors`]);
    expect(findings(text, null)).toEqual([
      `dynamic-sql@${STATEMENT_LINE} donors`,
    ]);
    expect(siteClass(text)).toEqual([`${STATEMENT_LINE} constant`]);
  });

  it("reports every escape form at every position of each retired column, in a whole statement, a format() argument and a concatenated operand, and calls each site constant, since each decodes exactly", () => {
    const missed = readers.execute.filter(
      (variant) =>
        !findings(variant.text).includes(
          `dynamic-sql@${STATEMENT_LINE} ${variant.table}`,
        ) || siteClass(variant.text).join(",") !== `${STATEMENT_LINE} constant`,
    );

    expect(missed.map((variant) => variant.label)).toEqual([]);
  });

  it('reports every U&"" spelling of a retired column in static code, qualified or bare', () => {
    const missed = readers.statics.filter(
      (variant) =>
        !findings(variant.text).includes(
          `sql-column@${STATEMENT_LINE} ${variant.table}`,
        ),
    );

    expect(missed.map((variant) => variant.label)).toEqual([]);
  });

  it("reports a retired column after each separator escape, which only an exact decode turns into whitespace", () => {
    const missed = separated.filter(
      (variant) =>
        !findings(variant.text).includes(
          `dynamic-sql@${STATEMENT_LINE} ${variant.table}`,
        ) || siteClass(variant.text).join(",") !== `${STATEMENT_LINE} constant`,
    );

    expect(missed.map((variant) => variant.label)).toEqual([]);
  });

  it("calls a site built from values when a literal holds an escape it does not decode exactly, so the site needs a pin", () => {
    const passed = unsupported.filter(
      (variant) =>
        siteClass(variant.text).join(",") !==
        `${STATEMENT_LINE} built from values`,
    );

    expect(passed.map((variant) => variant.label)).toEqual([]);
  });

  it("leaves each twin alone whose escape decodes to another character, and still calls its site constant", () => {
    const wrong = others.execute.filter(
      (variant) =>
        findings(variant.text).length > 0 ||
        siteClass(variant.text).join(",") !== `${STATEMENT_LINE} constant`,
    );

    expect(wrong.map((variant) => variant.label)).toEqual([]);

    const statics = others.statics.filter(
      (variant) => findings(variant.text).length > 0,
    );

    expect(statics.map((variant) => variant.label)).toEqual([]);
  });

  it("leaves a plain literal's backslash alone under the server's standard_conforming_strings, and an E'' or U&'' continuation decodes only in its own mode", () => {
    for (const { column, table } of RETIRED_COLUMNS) {
      const octal = `\\${codeUnitAt(column, column.length - 1)
        .toString(8)
        .padStart(3, "0")}`;

      const plain = fn(
        `EXECUTE 'SELECT ${column.slice(0, -1)}${octal} FROM public.${table}';`,
      );

      expect(findings(plain), column).toEqual([]);
      expect(siteClass(plain), column).toEqual([`${STATEMENT_LINE} constant`]);

      const continued = fn(
        `EXECUTE 'SELECT ${column.slice(0, -1)}'\n      '${octal} FROM public.${table}';`,
      );

      expect(findings(continued), column).toEqual([]);
      expect(siteClass(continued), column).toEqual([
        `${STATEMENT_LINE} constant`,
      ]);
    }
  });

  it('finds a retired call spelled with every escape form at every position, in EXECUTE text or as a U&"" name, with the retired signature\'s argument count', () => {
    const missed = calls.filter(
      (variant) =>
        !callArities(
          variant.text,
          variant.target.schema,
          variant.target.name,
        ).includes(variant.target.nargs),
    );

    expect(missed.map((variant) => variant.label)).toEqual([]);
  });

  it("finds no call in a twin whose escape decodes to another name", () => {
    const wrong = otherCalls.filter(
      (variant) =>
        callArities(variant.text, variant.target.schema, variant.target.name)
          .length > 0,
    );

    expect(wrong.map((variant) => variant.label)).toEqual([]);
  });
});

type Signature = (typeof RETIRED_SIGNATURES)[number];

const STRING_FORMS = [
  { form: "plain", reader: "'a, (b'", twin: "'a', '(b'" },
  { form: "plain, doubled quote", reader: "'a'', b)'", twin: "'a''', 'b'" },
  { form: "E''", reader: "E'a\\', (b'", twin: "E'a\\\\', 'b'" },
  { form: "E'' hex", reader: "E'\\x2c, )'", twin: "E'\\x2c', ')'" },
  { form: "U&''", reader: "U&'a, (b)'", twin: "U&'a', '(b)'" },
  {
    form: "U&'' UESCAPE",
    reader: "U&'a!002c, b)' UESCAPE '!'",
    twin: "U&'a' UESCAPE '!', 'b'",
  },
  { form: "$$", reader: "$$a, (b$$", twin: "$$a$$, $$(b$$" },
  { form: "$tag$", reader: "$q$a, b)$q$", twin: "$q$a$q$, $q$b)$q$" },
  {
    form: "$tag$ holding another tag's case",
    reader: "$q$a, $Q$, b)$q$",
    twin: "$Q$a$Q$, $q$b)$q$",
  },
  {
    form: "nested $tag$",
    reader: "$a$x, $b$, )$b$ y$a$",
    twin: "$a$x$a$, $b$ )$b$",
  },
  { form: "quoted identifier", reader: '"a, (b"', twin: '"a", "(b"' },
  { form: "B''", reader: "B'101'", twin: "B'1', B'0'" },
];

const COMMENTS = ["/* x, ( */", "-- y, )\n     ", "/* a /* b, ) */ c, ( */"];

function argumentList(target: Signature, position: number, value: string) {
  const parts = Array.from({ length: target.nargs }, (_, index) =>
    index === position ? value : "p",
  );

  return parts
    .map((part, index) =>
      index === 0 ? part : ` ${COMMENTS[index % COMMENTS.length]} ${part}`,
    )
    .join(",");
}

function argumentVariants() {
  const readers: { label: string; text: string; target: Signature }[] = [];
  const twins: { label: string; text: string; target: Signature }[] = [];

  for (const target of RETIRED_SIGNATURES) {
    for (let position = 0; position < target.nargs; position += 1) {
      for (const form of STRING_FORMS) {
        const label = `${target.schema}.${target.name}, ${form.form} at argument ${position + 1}`;
        readers.push({
          label,
          target,
          text: body(
            `PERFORM ${target.schema}.${target.name}(${argumentList(target, position, form.reader)});`,
          ),
        });
        twins.push({
          label,
          target,
          text: body(
            `PERFORM ${target.schema}.${target.name}(${argumentList(target, position, form.twin)});`,
          ),
        });
      }
    }
  }

  return { readers, twins };
}

describe("WP5 caller check, fail closed: one lexer blanks every string form and comment before arguments are counted, and an argument list it cannot read is a possible caller (review thread 4881722546)", () => {
  const { readers, twins } = argumentVariants();

  it("generates 708 readers and 708 twins: each string form at each argument position of each retired signature, with comments between the arguments", () => {
    expect(readers).toHaveLength(708);
    expect(twins).toHaveLength(708);
  });

  it("counts the review's exact call as seven arguments, a caller of the retired signature", () => {
    const arities = callArities(
      body(
        "PERFORM public.missionary_workspace_activity_create(p,p,p,$txt$a,b$txt$,'b','c',now());",
      ),
      "public",
      "missionary_workspace_activity_create",
    );

    expect(arities).toEqual([7]);
  });

  it("counts each reader with the retired signature's own argument count", () => {
    const miscounted = readers.filter(
      (variant) =>
        callArities(
          variant.text,
          variant.target.schema,
          variant.target.name,
        ).join(",") !== String(variant.target.nargs),
    );

    expect(miscounted.map((variant) => variant.label)).toEqual([]);
  });

  it("counts each twin, whose comma really separates arguments, as one argument more, which no retired signature accepts", () => {
    const wrong = twins.filter((variant) => {
      const arities = callArities(
        variant.text,
        variant.target.schema,
        variant.target.name,
      );

      return (
        arities.join(",") !== String(variant.target.nargs + 1) ||
        arities.some((arity: number | null) => accepts(variant.target, arity))
      );
    });

    expect(wrong.map((variant) => variant.label)).toEqual([]);
  });

  it("answers an argument list it cannot read, one that never closes or holds a string that never ends, as arity unknown, which counts as a caller", () => {
    for (const target of RETIRED_SIGNATURES) {
      for (const tail of ["p, p", "p, 'a, b);", "p, $q$a, b);", "p /* x"]) {
        const arities = callArities(
          `PERFORM ${target.schema}.${target.name}(${tail}`,
          target.schema,
          target.name,
        );

        expect(arities, `${target.name}(${tail}`).toEqual([null]);
        expect(
          arities.some((arity: number | null) => accepts(target, arity)),
        ).toBe(true);
      }
    }
  });

  it("does not count a call written inside a comment, and counts one inside a string literal by that literal's own text", () => {
    const target = RETIRED_SIGNATURES[3];
    assert.isDefined(target);
    expect(
      callArities(
        "-- PERFORM public.missionary_directory(p, p, p);\n/* public.missionary_directory(p, p, p) */",
        target.schema,
        target.name,
      ),
    ).toEqual([]);
    expect(
      callArities(
        "PERFORM cron_like('x', $job$SELECT public.missionary_directory(a, 'b, c', d)$job$);",
        target.schema,
        target.name,
      ),
    ).toEqual([3]);
    expect(
      callArities(
        "EXECUTE 'SELECT public.missionary_directory(' || x || ')';",
        target.schema,
        target.name,
      ),
    ).toEqual([null]);
  });
});

const CORRELATIONS = [
  { label: "uncorrelated", where: "" },
  { label: "correlated", where: " WHERE d.id IS NOT NULL" },
];

function derivedVariants() {
  const readers: Variant[] = [];
  const keepers: Variant[] = [];

  for (const { column: c, table } of RETIRED_COLUMNS) {
    for (const { label: correlation, where } of CORRELATIONS) {
      const exists = (inner: string) =>
        `PERFORM 1 FROM public.${table} d WHERE EXISTS (${inner});`;

      const add = (list: Variant[], form: string, text: string) =>
        list.push({
          label: `${table}.${c}, ${form}, ${correlation}`,
          table,
          text: fn(text),
        });

      add(
        readers,
        "the review's x(kept_id) hides it",
        exists(`SELECT ${c} FROM (SELECT 1 AS ${c}) x(kept_id)${where}`),
      );
      add(
        readers,
        "AS x (kept_id) hides it",
        exists(`SELECT ${c} FROM (SELECT 1 AS ${c}) AS x (kept_id)${where}`),
      );
      add(
        readers,
        "an inner y(kept_id) hides it two levels down",
        exists(
          `SELECT ${c} FROM (SELECT kept_id FROM (SELECT 1 AS ${c}) AS y(kept_id)) AS x${where}`,
        ),
      );
      add(
        readers,
        "an outer x(kept_id) renames it after the inner level kept it",
        exists(
          `SELECT ${c} FROM (SELECT ${c} FROM (SELECT 1 AS ${c}) AS y) AS x(kept_id)${where}`,
        ),
      );
      add(
        readers,
        "a read inside a derived body passes over its own level",
        exists(
          `SELECT 1 FROM (SELECT ${c} FROM (SELECT 1 AS other) AS y(kept_id)) AS x${where}`,
        ),
      );
      add(
        readers,
        "an alias list over SELECT *",
        exists(
          `SELECT ${c} FROM (SELECT * FROM (SELECT 1 AS a, 2 AS b) AS s) AS x(kept_id)${where}`,
        ),
      );
      add(
        readers,
        "an alias list shorter than the projection",
        exists(
          `SELECT ${c} FROM (SELECT 1 AS ${c}, 2 AS other) AS x(kept_id)${where}`,
        ),
      );
      add(
        readers,
        "VALUES under another name",
        exists(`SELECT ${c} FROM (VALUES (1)) AS x(kept_id)${where}`),
      );
      add(
        readers,
        "a set-returning function under another name",
        exists(`SELECT ${c} FROM unnest(ARRAY[1]) AS x(kept_id)${where}`),
      );
      add(
        readers,
        "a CTE's column list hides it",
        exists(
          `WITH x(kept_id) AS (SELECT 1 AS ${c}) SELECT ${c} FROM x${where}`,
        ),
      );
      add(
        readers,
        "a read inside a CTE body passes over the level that holds its WITH",
        exists(
          `WITH x AS (SELECT ${c} FROM (SELECT 1 AS other) AS y(kept_id)) SELECT 1 FROM x${where}`,
        ),
      );
      add(
        readers,
        "a CTE's column list hides it two CTEs down",
        exists(
          `WITH y(kept_id) AS (SELECT 1 AS ${c}), x AS (SELECT kept_id FROM y) SELECT ${c} FROM x${where}`,
        ),
      );
      add(
        readers,
        "a LATERAL body's y(kept_id) hides it, so the read is the outer table's",
        `PERFORM 1 FROM public.${table} AS d, LATERAL (SELECT ${c} FROM (SELECT 1 AS ${c}) AS y(kept_id)${where}) AS x;`,
      );
      const precedingColumns = table === "profiles" ? 10 : 2;
      add(
        readers,
        "the retired table itself takes a column alias list",
        `PERFORM 1 FROM public.parties AS d WHERE EXISTS (SELECT t.renamed FROM public.${table} AS t(${Array.from({ length: c === "role" ? 9 : precedingColumns }, (_, i) => `a${i}`).join(", ")}, renamed)${where});`,
      );
      add(
        keepers,
        "x keeps it under its own name",
        exists(`SELECT ${c} FROM (SELECT 1 AS ${c}) AS x(${c})${where}`),
      );
      add(
        keepers,
        "x renames another column to it",
        exists(`SELECT ${c} FROM (SELECT 1 AS kept_id) AS x(${c})${where}`),
      );
      add(
        keepers,
        "x renames an inner rename to it, two levels",
        exists(
          `SELECT ${c} FROM (SELECT kept_id FROM (SELECT 1 AS other) AS y(kept_id)) AS x(${c})${where}`,
        ),
      );
      add(
        keepers,
        "an inner y renames to it and x keeps it, two levels",
        exists(
          `SELECT ${c} FROM (SELECT ${c} FROM (SELECT 1 AS kept_id) AS y(${c})) AS x${where}`,
        ),
      );
      add(
        keepers,
        "a read inside a derived body that its own inner level owns",
        exists(
          `SELECT 1 FROM (SELECT ${c} FROM (SELECT 1 AS other) AS y(${c})) AS x${where}`,
        ),
      );
      add(
        keepers,
        "VALUES under its full alias list",
        exists(`SELECT ${c} FROM (VALUES (1)) AS x(${c})${where}`),
      );
      add(
        keepers,
        "an alias list as long as the projection",
        exists(
          `SELECT ${c} FROM (SELECT 1 AS a, 2 AS b) AS x(${c}, other)${where}`,
        ),
      );
      add(
        keepers,
        "a CTE's column list names it",
        exists(
          `WITH x(${c}) AS (SELECT 1 AS kept_id) SELECT ${c} FROM x${where}`,
        ),
      );
      add(
        keepers,
        "a read inside a CTE body that its own inner level owns",
        exists(
          `WITH x AS (SELECT ${c} FROM (SELECT 1 AS other) AS y(${c})) SELECT 1 FROM x${where}`,
        ),
      );
      add(
        keepers,
        "a CTE's column list names it two CTEs down",
        exists(
          `WITH y(${c}) AS (SELECT 1 AS kept_id), x AS (SELECT ${c} FROM y) SELECT ${c} FROM x${where}`,
        ),
      );
      add(
        keepers,
        "a LATERAL body's y renames to it",
        `PERFORM 1 FROM public.${table} AS d, LATERAL (SELECT ${c} FROM (SELECT 1 AS kept_id) AS y(${c})${where}) AS x;`,
      );
    }
  }

  return { keepers, readers };
}

describe("WP5 scanner, fail closed: a derived table or CTE owns the names its column list gives, and one whose names it cannot determine owns none (review thread 4881722552)", () => {
  const { keepers, readers } = derivedVariants();

  it("generates 112 readers and 88 relations that really own the name, each read with the catalog and without", () => {
    expect(readers).toHaveLength(112);
    expect(keepers).toHaveLength(88);
  });

  it("reports the review's exact statement, with the catalog and without", () => {
    const text = fn(
      "PERFORM 1 FROM public.donors d WHERE EXISTS (SELECT profile_id FROM (SELECT 1 AS profile_id) x(kept_id));",
    );

    expect(findings(text)).toEqual([`sql-column@${STATEMENT_LINE} donors`]);
    expect(findings(text, null)).toEqual([
      `sql-column@${STATEMENT_LINE} donors`,
    ]);
  });

  it("reports the outer retired table's column wherever a derived table or CTE does not own the name, at one and two levels, correlated and not", () => {
    for (const columns of [CATALOG, null]) {
      const missed = readers.filter(
        (variant) =>
          !findings(variant.text, columns).includes(
            `sql-column@${STATEMENT_LINE} ${variant.table}`,
          ),
      );

      expect(
        missed.map((variant) => variant.label),
        columns ? "with the catalog" : "without",
      ).toEqual([]);
    }
  });

  it("leaves a read alone that a derived table or CTE really owns through its column list", () => {
    for (const columns of [CATALOG, null]) {
      const wrong = keepers.filter(
        (variant) => findings(variant.text, columns).length > 0,
      );

      expect(
        wrong.map((variant) => variant.label),
        columns ? "with the catalog" : "without",
      ).toEqual([]);
    }
  });
});

describe("WP5 scanner decisions that require a complete expression or relation", () => {
  it.each(RETIRED_COLUMNS)(
    "uses the first UNION branch's output names for $table.$column",
    ({ column, table }) => {
      const text = fn(
        `PERFORM 1 FROM public.${table} d WHERE EXISTS (SELECT ${column} FROM (SELECT 1 AS kept UNION ALL SELECT 2 AS ${column}) x);`,
      );

      expect(findings(text)).toEqual([`sql-column@${STATEMENT_LINE} ${table}`]);
    },
  );

  it.each(RETIRED_SIGNATURES)(
    "reads the reconstructed constant call to $name and refuses mismatched brackets",
    (target) => {
      const args = Array.from({ length: target.nargs }, () => "p").join(", ");
      const sql = `EXECUTE format('SELECT ${target.schema}.%I(${args})', '${target.name}');`;
      expect(callArities(sql, target.schema, target.name)).toContain(
        target.nargs,
      );
      expect(
        callArities(
          `SELECT ${target.schema}.${target.name}(array[1), p]);`,
          target.schema,
          target.name,
        ),
      ).toEqual([null]);
    },
  );

  it("follows a retired star through a column list even when only the new name is read", () => {
    for (const q of [
      "SELECT x.link FROM (SELECT * FROM public.donors) x(id, tenant, link);",
      "WITH x(id, tenant, link) AS (SELECT d.* FROM public.donors d) SELECT link FROM x;",
    ]) {
      expect(findings(fn(q))).toContain(`sql-column@${STATEMENT_LINE} donors`);
    }
  });

  it("continues correlated lookup past a kept table whose column list renames its original columns", () => {
    const q =
      "SELECT 1 FROM donors d WHERE EXISTS (SELECT profile_id FROM kept AS k(kept_id));";

    expect(findings(fn(q), { ...CATALOG, kept: ["profile_id"] })).toEqual([
      `sql-column@${STATEMENT_LINE} donors`,
    ]);
  });

  it("does not borrow an alias from a subquery to dismiss a PL/pgSQL row field", () => {
    const sql =
      "DECLARE r public.donors%ROWTYPE; BEGIN PERFORM r.profile_id WHERE EXISTS (SELECT 1 FROM public.parties AS r); END";

    expect(findings(sql)).toContain("row-variable@1 donors");
  });

  it("uses the routine's explicit conforming setting and accepts comments in a Unicode escape clause", () => {
    const sql = fn(
      "EXECUTE U&'SELECT profile!005fid FROM public.donors' /* gap */ UESCAPE /* gap */ '!';",
      " SET standard_conforming_strings TO 'on'",
    );

    expect(findings(sql)).toContain(`dynamic-sql@${STATEMENT_LINE} donors`);
    expect(siteClass(sql)).toEqual([`${STATEMENT_LINE} constant`]);
  });

  it("requires a pin when a constant DO command contains a value-built EXECUTE", () => {
    const q = fn("EXECUTE 'DO $do$ BEGIN EXECUTE v_sql; END $do$';");
    expect(siteClass(q)).toEqual([`${STATEMENT_LINE} built from values`]);
  });

  it("uses a qualified catalog relation instead of pooling column names across schemas", () => {
    const columns = { ...CATALOG, "a.kept": ["id"], "b.kept": ["profile_id"] };

    for (const [schema, reads] of [
      ["a", true],
      ["b", false],
    ] as const) {
      const sql = fn(
        `PERFORM 1 FROM public.donors d WHERE EXISTS (SELECT profile_id FROM ${schema}.kept);`,
      );

      expect(findings(sql, columns)).toEqual(
        reads ? [`sql-column@${STATEMENT_LINE} donors`] : [],
      );
    }
  });

  it("refuses an uncertain string mode before counting call arguments", () => {
    const sql = String.raw`SET standard_conforming_strings = off; SELECT public.missionary_directory('a\',b', p, p)`;
    expect(callArities(sql, "public", "missionary_directory")).toContain(null);
  });

  it("leaves commas in array constructors out of a projection's width", () => {
    const sql = fn(
      "SELECT 1 FROM donors d WHERE EXISTS (SELECT profile_id FROM (SELECT ARRAY[1,2]) x(profile_id));",
    );

    expect(findings(sql)).toEqual([]);
  });

  it("only takes star sources from the projection's own query level", () => {
    const sql = fn(
      "PERFORM 1 FROM donors d WHERE EXISTS (SELECT profile_id FROM (SELECT * FROM public.parties WHERE EXISTS (SELECT 1 FROM public.kept)) x);",
    );

    expect(findings(sql, { ...CATALOG, kept: ["profile_id"] })).toEqual([
      `sql-column@${STATEMENT_LINE} donors`,
    ]);
  });

  it("requires a pin when a format argument is unread even if its placeholder is absent", () => {
    expect(siteClass(fn("EXECUTE format('SELECT 1', E'\\ud800');"))).toEqual([
      `${STATEMENT_LINE} built from values`,
    ]);
  });
});

describe("WP5 scanner, fifth review: each shape the review named is read as Postgres reads it", () => {
  it("reads a dollar quote whose tag holds a non-ASCII letter, which Postgres allows, up to the top of the Basic Multilingual Plane and beyond it, so a narrower range fails, and keeps its own source ASCII so no re-encoding can change a character class (review thread 4883899923)", () => {
    for (const tag of [
      "q",
      "\u00E9",
      "\u6F22",
      "a\u6F22",
      "\uFFDC",
      "\uD835\uDC00",
    ]) {
      const quoted = (content: string) => `$${tag}$${content}$${tag}$`;
      expect(
        findings(
          fn(
            `PERFORM ${quoted("it's")}; PERFORM 1 FROM public.donors WHERE profile_id = p;`,
          ),
        ),
      ).toEqual([`sql-column@${STATEMENT_LINE} donors`]);
      expect(siteClass(fn(`EXECUTE ${quoted("SELECT 1")};`))).toEqual([
        `${STATEMENT_LINE} constant`,
      ]);
      expect(
        findings(
          fn(`EXECUTE ${quoted("SELECT profile_id FROM public.donors")};`),
        ),
      ).toContain(`dynamic-sql@${STATEMENT_LINE} donors`);
    }

    const source = readFileSync(
      fileURLToPath(
        new URL(
          "../../../scripts/verify/wp5-column-references.mjs",
          import.meta.url,
        ),
      ),
      "utf-8",
    );

    expect(source.match(/[^\t\n\r -~]/g) ?? []).toEqual([]);
  });

  it("binds a CTE's name and alias whatever the CTE is called, so a read through it reaches the retired table its star selects, and a CTE projecting a live value under the retired name stays clean (review thread 4883899935)", () => {
    for (const columns of [CATALOG, null]) {
      for (const q of [
        "WITH x AS (SELECT * FROM public.donors) SELECT x.profile_id FROM x;",
        "WITH x AS (SELECT * FROM public.donors) SELECT y.profile_id FROM x AS y;",
        "WITH x AS (SELECT d.* FROM public.donors d) SELECT y.profile_id FROM x y JOIN public.parties pt ON pt.id = y.party_id;",
      ]) {
        expect(findings(fn(q), columns)).toEqual([
          `sql-column@${STATEMENT_LINE} donors`,
        ]);
      }

      expect(
        findings(
          fn(
            "WITH x AS (SELECT pt.id AS profile_id FROM public.parties pt) SELECT x.profile_id FROM x;",
          ),
          columns,
        ),
      ).toEqual([]);
    }
  });

  it("lets a nonrecursive CTE see only the siblings declared before it, never itself, while a recursive one sees itself (review thread 4883899948)", () => {
    for (const columns of [CATALOG, null]) {
      for (const q of [
        "WITH donors AS (SELECT * FROM donors) SELECT d.profile_id FROM donors d;",
        "WITH donors AS (SELECT * FROM donors) SELECT profile_id FROM donors;",
        "WITH RECURSIVE donors AS (SELECT * FROM public.donors UNION ALL SELECT * FROM donors) SELECT d.profile_id FROM donors d;",
      ]) {
        expect(findings(fn(q), columns)).toEqual([
          `sql-column@${STATEMENT_LINE} donors`,
        ]);
      }

      for (const q of [
        "WITH a AS (SELECT pt.id AS profile_id FROM public.parties pt), donors AS (SELECT * FROM a) SELECT d.profile_id FROM donors d;",
        "WITH RECURSIVE donors AS (SELECT pt.id AS profile_id FROM public.parties pt UNION ALL SELECT d.profile_id FROM donors d) SELECT d.profile_id FROM donors d;",
      ]) {
        expect(findings(fn(q), columns)).toEqual([]);
      }
    }

    expect(
      scanText(
        "packages/api/src/q.ts",
        "export const q = `WITH donors AS (SELECT * FROM donors) SELECT d.profile_id FROM donors d`;",
      ).map((finding: Finding) => `${finding.kind} ${finding.table}`),
    ).toEqual(["sql-column donors"]);
  });

  it("reports a read in a SET value on its own, so it cannot ride the pin of the write beside it, while the seed's pinned upserts still match their pins (review thread 4883899958)", () => {
    const seedPath = "supabase/seed.sql";

    const seed = readFileSync(
      fileURLToPath(new URL(`../../../${seedPath}`, import.meta.url)),
      "utf-8",
    );

    const entry = RELEASE_12_RETIREMENT_LIST.filter(
      (item: { path: string }) => item.path === seedPath,
    );

    const judged = (text: string) => {
      const { stale, unallowed } = z
        .object({
          stale: z.array(z.unknown()),
          unallowed: z.array(
            z.object({ line: z.number(), kind: z.string(), table: z.string() }),
          ),
        })
        .parse(evaluate(scanText(seedPath, text), entry));

      return {
        stale: stale.length,
        unallowed: unallowed.map(
          (finding: Finding) =>
            `${finding.line} ${finding.kind} ${finding.table}`,
        ),
      };
    };

    expect(judged(seed)).toEqual({ stale: 0, unallowed: [] });
    const value = "  email = EXCLUDED.email,\n  first_name";
    const at = seed.indexOf(value);
    expect(at).toBeGreaterThan(0);
    const line = seed.slice(0, at).split("\n").length;
    const read = `${seed.slice(0, at)}  email = (SELECT role FROM public.profiles LIMIT 1),\n  first_name${seed.slice(at + value.length)}`;
    expect(judged(read)).toEqual({
      stale: 0,
      unallowed: [`${line} sql-column profiles`],
    });
    const write = `sql-write@${STATEMENT_LINE} profiles`;
    const column = `sql-column@${STATEMENT_LINE} profiles`;

    for (const [q, expected] of [
      [
        "INSERT INTO public.profiles (id, role) VALUES (p, 'x') ON CONFLICT (id) DO UPDATE SET email = (SELECT role FROM public.profiles LIMIT 1);",
        [write, column],
      ],
      [
        "UPDATE public.profiles SET email = role, role = 'x' WHERE id = p;",
        [write, column],
      ],
      [
        "INSERT INTO public.profiles (id, role) VALUES (p, 'x') ON CONFLICT (id) DO UPDATE SET role = EXCLUDED.role;",
        [write],
      ],
      [
        "UPDATE public.profiles SET role = 'x', tenant_id = NULL WHERE id = p;",
        [write],
      ],
    ] as const) {
      expect(findings(fn(q))).toEqual(expected);
    }
  });

  it.each(["IS DISTINCT FROM", "IS NOT DISTINCT /* gap */ FROM"])(
    "keeps UPDATE targets after %s separate from the real FROM clause",
    (comparison) => {
      const kept = `UPDATE public.parties AS t
        SET display_name = CASE WHEN t.display_name ${comparison} s.email
              THEN s.email ELSE t.display_name END,
            tenant_id = t.tenant_id
        FROM public.profiles AS s WHERE s.id = t.id;`;

      const retired = `UPDATE public.profiles AS u
        SET email = CASE WHEN u.email ${comparison} q.display_name
              THEN q.display_name ELSE u.email END,
            role = DEFAULT
        FROM (SELECT a.id, a.display_name, a.tenant_id FROM public.parties AS a) AS q
        WHERE u.id = q.id;`;

      for (const columns of [CATALOG, null]) {
        expect(scanText("update.sql", kept, { columns })).toEqual([]);
        expect(scanText("update.sql", retired, { columns })).toMatchObject([
          { kind: "sql-write", table: "profiles", uses: ["role"] },
        ]);
        const read = kept.replace("THEN s.email", "THEN s.role::text");
        expect(scanText("update.sql", read, { columns })).toMatchObject([
          { kind: "sql-column", table: "profiles", line: 3 },
        ]);
      }
    },
  );

  it("keeps EXCLUDED reads after IS DISTINCT FROM in the same upsert", () => {
    for (const comparison of [
      "IS DISTINCT FROM",
      "IS NOT DISTINCT /* alias */ FROM",
    ]) {
      const head =
        "INSERT INTO public.profiles (id, email) VALUES ($1, $2) ON CONFLICT (id) DO UPDATE SET ";

      const changed = `profiles.email ${comparison} EXCLUDED.email`;
      const set = `updated_at = CASE WHEN ${changed} THEN EXCLUDED.updated_at ELSE profiles.updated_at END`;

      for (const columns of [CATALOG, null]) {
        for (const [tail, use] of [
          [`${set} WHERE EXCLUDED . role IS NOT NULL`, "excluded:role->where"],
          [`${set}, email = EXCLUDED.role::text`, "excluded:role->email"],
        ]) {
          const sql = `${head}${tail} RETURNING id;`;

          for (const [file, source] of [
            ["upsert.sql", sql],
            ["routine.sql", fn(sql)],
            ["upsert.ts", `const q = \`${sql}\`;`],
          ]) {
            const uses = scanText(file, source, { columns }).flatMap(
              (finding: Finding & { uses?: string[] }) =>
                finding.table === "profiles" && finding.kind === "sql-write"
                  ? [finding.uses]
                  : [],
            );

            expect(uses, source).toContainEqual(expect.arrayContaining([use]));
          }
        }

        expect(
          scanText(
            "upsert.sql",
            `${head}${set} WHERE EXCLUDED.email IS NOT NULL;`,
            { columns },
          ),
        ).toEqual([]);
      }
    }
  });

  it("pins each EXCLUDED read to its assignment, including repeats and the conflict predicate, independently of the insert column list", () => {
    const file = "supabase/seed.sql";

    const seed = readFileSync(
      fileURLToPath(new URL(`../../../${file}`, import.meta.url)),
      "utf-8",
    );

    const entries = RELEASE_12_RETIREMENT_LIST.filter(
      (entry: { path: string }) => entry.path === file,
    );

    const judge = (source: string) => evaluate(scanText(file, source), entries);
    expect(judge(seed)).toEqual({ stale: [], unallowed: [] });
    const donor = seed.indexOf("INSERT INTO public.donors (id,");
    const donorEnd = seed.indexOf(";", donor);
    expect(donor).toBeGreaterThanOrEqual(0);
    expect(donorEnd).toBeGreaterThan(donor);

    const withDonorProfileRead = judge(
      `${seed.slice(
        0,
        donorEnd,
      )} ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.profile_id::text${seed.slice(
        donorEnd,
      )}`,
    );

    expect(withDonorProfileRead.unallowed).toMatchObject([
      { table: "donors", uses: ["profile_id", "excluded:profile_id->name"] },
    ]);
    expect(withDonorProfileRead.stale).toHaveLength(1);
    const start = seed.indexOf("INSERT INTO public.profiles (");
    const end = seed.indexOf(";", start);
    expect(start).toBeGreaterThanOrEqual(0);
    expect(end).toBeGreaterThan(start);

    for (const [original, replacement] of [
      ["first_name = EXCLUDED.first_name", "first_name = EXCLUDED.role::text"],
      ["role = EXCLUDED.role", "role = coalesce(EXCLUDED.role, EXCLUDED.role)"],
      ["role = EXCLUDED.role", "role = NULL"],
      [
        "updated_at = EXCLUDED.updated_at;",
        "updated_at = EXCLUDED.updated_at WHERE EXCLUDED.role IS NULL;",
      ],
      [
        "updated_at = EXCLUDED.updated_at;",
        "updated_at = CASE WHEN profiles.email IS DISTINCT FROM EXCLUDED.email THEN EXCLUDED.updated_at ELSE profiles.updated_at END WHERE EXCLUDED . role IS NOT NULL;",
      ],
    ] as const) {
      const changed =
        seed.slice(0, start) +
        seed.slice(start, end + 1).replace(original, replacement) +
        seed.slice(end + 1);

      expect(changed, original).not.toBe(seed);
      expect(judge(changed).unallowed, replacement).toHaveLength(1);
      expect(judge(changed).stale, replacement).toHaveLength(1);
    }

    const upsert = (table: string) =>
      `INSERT INTO public.${table} (id) VALUES ($1) ON CONFLICT (id) DO UPDATE SET id = EXCLUDED /* row */ . profile_id;`;

    expect(scanText(file, upsert("notification_queue"))).toEqual([]);
    expect(scanText(file, upsert("donors"))).toMatchObject([
      {
        kind: "sql-write",
        table: "donors",
        uses: ["profile_id", "excluded:profile_id->id"],
      },
    ]);
  });

  it('reads a tracked non-SQL file whose only spelling of a retired column is a U&"" identifier, through the repository scan as through scanText (review thread 4883899968)', () => {
    const root = mkdtempSync(path.join(tmpdir(), "core-wp5-prefilter-"));

    try {
      const git = (...args: string[]) =>
        execFileSync("git", args, {
          cwd: root,
          env: repositoryGitEnvironment(),
          stdio: "ignore",
        });

      git("init", "--quiet");
      mkdirSync(path.join(root, "scripts"));

      const files = {
        "scripts/clean.mjs":
          "export const q = `SELECT d.id FROM public.donors d`;\n",
        "scripts/escaped.mjs":
          'export const q = String.raw`SELECT d.U&"prof\\0069le_id" FROM public.donors d`;\n',
        "scripts/plain.mjs":
          "export const q = `SELECT d.profile_id FROM public.donors d`;\n",
      };

      for (const [file, text] of Object.entries(files)) {
        writeFileSync(path.join(root, file), text);
      }

      git("add", ".");

      const described = (found: (Finding & { path: string })[]) =>
        found.map((finding) => `${finding.path} ${finding.kind}`);

      expect(
        described(
          scanText("scripts/escaped.mjs", files["scripts/escaped.mjs"]),
        ),
      ).toEqual(["scripts/escaped.mjs sql-column"]);
      vi.stubEnv("GIT_INDEX_FILE", path.join(root, "other-index"));
      expect(described(scanRepository(root))).toEqual([
        "scripts/escaped.mjs sql-column",
        "scripts/plain.mjs sql-column",
      ]);
    } finally {
      vi.unstubAllEnvs();
      rmSync(root, { force: true, recursive: true });
    }
  });

  it("reports a CTE that can carry a retired column when its FROM item renames it with a column-alias list, as it reports a retired base table so renamed (confirmation of the fourth piece, BLOCKING 1: R1, R3, R7, S12)", () => {
    for (const columns of [CATALOG, null]) {
      for (const q of [
        "WITH x AS (SELECT * FROM public.donors) SELECT profile_id INTO v FROM x AS y(a);",
        "PERFORM 1 FROM public.parties pa WHERE EXISTS (WITH x AS (SELECT * FROM public.donors) SELECT profile_id FROM x y(a));",
        "WITH x AS (SELECT * FROM public.donors) SELECT profile_id INTO v FROM public.parties pa JOIN x y(a) ON y.a = pa.id;",
        "WITH a AS (SELECT * FROM public.donors), b AS (SELECT * FROM a) SELECT profile_id INTO v FROM b AS bb(k);",
      ]) {
        expect(findings(fn(q), columns)).toEqual([
          `sql-column@${STATEMENT_LINE} donors`,
        ]);
      }

      expect(
        findings(
          fn(
            "WITH x AS (SELECT pt.id, pt.tenant_id FROM public.parties pt) SELECT a INTO v FROM x AS y(a);",
          ),
          columns,
        ),
      ).toEqual([]);
    }
  });

  it("reads the relations of a parenthesised join, and a star over two retired tables reports both (confirmation of the fourth piece, S3)", () => {
    const both = [
      `sql-column@${STATEMENT_LINE} donors`,
      `sql-column@${STATEMENT_LINE} missionaries`,
    ];

    for (const columns of [CATALOG, null]) {
      for (const [q, expected] of [
        [
          "PERFORM x.profile_id FROM (SELECT * FROM (public.donors d JOIN public.missionaries m ON m.id = d.id)) x;",
          both,
        ],
        [
          "PERFORM x.profile_id FROM (SELECT * FROM public.donors d JOIN public.missionaries m ON m.id = d.id) x;",
          both,
        ],
        [
          "PERFORM d.profile_id FROM (public.donors d JOIN public.parties pa ON pa.id = d.party_id);",
          [`sql-column@${STATEMENT_LINE} donors`],
        ],
        [
          "PERFORM profile_id FROM (public.donors d JOIN public.parties pa ON pa.id = d.party_id);",
          [`sql-column@${STATEMENT_LINE} donors`],
        ],
        [
          "PERFORM 1 FROM public.parties pa JOIN ((public.donors d JOIN public.missionaries m ON m.id = d.id)) ON true WHERE d.profile_id = p;",
          [`sql-column@${STATEMENT_LINE} donors`],
        ],
        [
          "PERFORM x.display_name FROM (SELECT * FROM (public.parties pa JOIN public.donors d ON d.party_id = pa.id)) x;",
          [],
        ],
      ] as const) {
        expect(findings(fn(q), columns)).toEqual(expected);
      }
    }
  });

  it("follows a star whose qualifier the projection's own FROM does not bind, such as a LATERAL star of an outer alias, to the statement's binding of that name, and reads a schema-qualified star (confirmation of the fourth piece, 5e, 5f, S4)", () => {
    for (const columns of [CATALOG, null]) {
      for (const q of [
        "PERFORM x.profile_id FROM public.donors d CROSS JOIN LATERAL (SELECT d.*) x;",
        "PERFORM x.profile_id FROM public.donors d CROSS JOIN LATERAL (SELECT d.* FROM public.parties pa WHERE pa.id = d.party_id) x;",
        "PERFORM x.profile_id FROM (SELECT public.donors.* FROM public.donors) x;",
        "PERFORM profile_id FROM (SELECT public.donors.* FROM public.donors) x;",
      ]) {
        expect(findings(fn(q), columns)).toEqual([
          `sql-column@${STATEMENT_LINE} donors`,
        ]);
      }

      for (const q of [
        "PERFORM x.display_name FROM public.parties pa CROSS JOIN LATERAL (SELECT pa.*) x;",
        "PERFORM x.profile_id FROM public.parties pa CROSS JOIN LATERAL (SELECT pa.*) x;",
      ]) {
        expect(findings(fn(q), columns)).toEqual([]);
      }
    }
  });

  it("reads a derived table whose query opens with a parenthesised branch, such as a UNION of parenthesised SELECTs (confirmation of the fourth piece, P1)", () => {
    for (const columns of [CATALOG, null]) {
      for (const q of [
        "PERFORM x.profile_id FROM ((SELECT * FROM public.donors) UNION ALL (SELECT * FROM public.donors)) x;",
        "PERFORM profile_id FROM ((SELECT * FROM public.donors) UNION ALL (SELECT * FROM public.donors)) x;",
        "PERFORM x.profile_id FROM ((SELECT * FROM public.parties) UNION ALL (SELECT * FROM public.donors)) x;",
        "PERFORM x.profile_id FROM ((SELECT * FROM public.donors)) x;",
        "PERFORM x.profile_id FROM (((SELECT * FROM public.donors) UNION (SELECT * FROM public.donors)) EXCEPT (SELECT * FROM public.donors)) x;",
        "PERFORM x.profile_id FROM ((SELECT * FROM public.donors) UNION ALL (SELECT * FROM public.donors)) x(a);",
        "PERFORM x.profile_id FROM ((SELECT * FROM public.parties) UNION ALL SELECT * FROM public.donors) x;",
        "PERFORM x.profile_id FROM (SELECT * FROM public.parties UNION ALL SELECT * FROM public.donors) x;",
      ]) {
        expect(findings(fn(q), columns)).toEqual([
          `sql-column@${STATEMENT_LINE} donors`,
        ]);
      }

      for (const q of [
        "PERFORM x.display_name FROM ((SELECT * FROM public.parties) UNION ALL (SELECT * FROM public.parties)) x;",
        "PERFORM x.id FROM ((SELECT d.id FROM public.donors d) UNION ALL (SELECT pa.id FROM public.parties pa)) x;",
      ]) {
        expect(findings(fn(q), columns)).toEqual([]);
      }
    }
  });
});

describe("WP5 scanner, sixth piece: no shape that reported before the fifth piece is silent after it", () => {
  it("reports each shape the confirmation of the fifth piece named, in a function body, as a statement and as application code, with the catalog and without: a parenthesised join that opens with a subquery binds its tables at the level that holds it, as a plain join does, while a parenthesised set operation stays a derived table's query (H12, H14, H15, K8, K9, K10; P1, S3 and H09 to H11 kept); and a CTE whose body is a data-modifying statement with RETURNING or a TABLE command, whose select list the scanner does not read, answers as its target, so a retired target carries its retired columns while a kept target read by a retired column's name stays clean (H37, H38, K1, K3 to K7); and a LATERAL star of an outer name bound to a CTE answers through that CTE's projection (H28)", () => {
    const cases: readonly (readonly [string, string, readonly string[]])[] = [
      [
        "H12",
        "PERFORM profile_id FROM ((SELECT 1 AS k) s JOIN public.donors d ON true);",
        ["donors"],
      ],
      [
        "H14",
        "PERFORM x.profile_id FROM (SELECT * FROM ((SELECT 1 AS k) s JOIN public.donors d ON true)) x;",
        ["donors"],
      ],
      [
        "H15",
        "PERFORM 1 FROM ((SELECT 1 AS k) s JOIN public.donors d ON d.id = p) WHERE profile_id IS NOT NULL;",
        ["donors"],
      ],
      [
        "K8",
        "PERFORM 1 FROM public.parties pa JOIN ((SELECT 1 AS k) s JOIN public.donors d ON true) ON true WHERE profile_id = p;",
        ["donors"],
      ],
      [
        "K9",
        "PERFORM profile_id FROM ((SELECT id FROM public.parties WHERE id = p) pa JOIN public.donors d ON d.party_id = pa.id);",
        ["donors"],
      ],
      [
        "K10",
        "PERFORM profile_id FROM ((SELECT id FROM public.parties) pa JOIN public.donors d ON d.party_id = pa.id);",
        ["donors"],
      ],
      [
        "P1",
        "PERFORM x.profile_id FROM ((SELECT * FROM public.donors) UNION ALL (SELECT * FROM public.donors)) x;",
        ["donors"],
      ],
      [
        "S3",
        "PERFORM x.profile_id FROM (SELECT * FROM public.parties pa JOIN (public.donors d JOIN public.missionaries m ON m.id = d.missionary_id) ON pa.id = d.party_id) x;",
        ["donors", "missionaries"],
      ],
      [
        "H09",
        "PERFORM d.profile_id FROM (((public.donors d JOIN public.parties pa ON pa.id = d.party_id) JOIN public.parties pb ON true) JOIN public.parties pc ON true);",
        ["donors"],
      ],
      [
        "H10",
        "PERFORM profile_id FROM (((public.donors d JOIN public.parties pa ON pa.id = d.party_id) JOIN public.parties pb ON true) JOIN public.parties pc ON true);",
        ["donors"],
      ],
      [
        "H11",
        "PERFORM x.profile_id FROM (SELECT d.* FROM (((public.donors d JOIN public.parties pa ON true) JOIN public.parties pb ON true) JOIN public.parties pc ON true)) x;",
        ["donors"],
      ],
      [
        "H37",
        "WITH m AS (TABLE public.donors) SELECT 1 INTO v FROM public.donors d WHERE EXISTS (SELECT 1 FROM m d WHERE d.profile_id = p);",
        ["donors"],
      ],
      [
        "H38",
        "WITH m AS (DELETE FROM public.donors WHERE id = p RETURNING *) SELECT 1 INTO v FROM public.donors d WHERE EXISTS (SELECT 1 FROM m d WHERE d.profile_id = p);",
        ["donors"],
      ],
      [
        "K1",
        "WITH m AS (DELETE FROM public.donors WHERE id = p RETURNING *) SELECT m.profile_id INTO v FROM m;",
        ["donors"],
      ],
      [
        "K3",
        "WITH m AS (TABLE public.donors) SELECT m.profile_id INTO v FROM m;",
        ["donors"],
      ],
      [
        "K4",
        "WITH moved AS (DELETE FROM public.donors WHERE id = p RETURNING *) SELECT (SELECT count(*) FROM public.donors d WHERE d.id = p), (SELECT d.profile_id FROM moved d LIMIT 1) INTO v;",
        ["donors"],
      ],
      [
        "K5",
        "WITH m AS (UPDATE public.donors SET status = 'x' WHERE id = p RETURNING *) SELECT 1 INTO v FROM public.donors d WHERE EXISTS (SELECT 1 FROM m d WHERE d.profile_id = p);",
        ["donors"],
      ],
      [
        "K6",
        "WITH m AS (INSERT INTO public.donors (id) VALUES (p) RETURNING *) SELECT 1 INTO v FROM public.donors d WHERE EXISTS (SELECT 1 FROM m d WHERE d.profile_id = p);",
        ["donors"],
      ],
      [
        "K7",
        "WITH d AS (DELETE FROM public.donors WHERE id = p RETURNING *) SELECT 1 INTO v FROM public.donors d2 WHERE EXISTS (SELECT 1 FROM d WHERE d.profile_id = p);",
        ["donors"],
      ],
      [
        "a kept target read by a retired column's name",
        "WITH m AS (DELETE FROM public.notification_queue WHERE id = p RETURNING *) SELECT m.profile_id INTO v FROM m;",
        [],
      ],
      [
        "H28",
        "WITH c AS (SELECT * FROM public.donors) SELECT x.profile_id INTO v FROM c CROSS JOIN LATERAL (SELECT c.*) x;",
        ["donors"],
      ],
      [
        "H28 aliased",
        "WITH c AS (SELECT * FROM public.donors) SELECT x.profile_id INTO v FROM c AS y CROSS JOIN LATERAL (SELECT y.*) x;",
        ["donors"],
      ],
      [
        "H28 live value",
        "WITH c AS (SELECT pa.id AS profile_id FROM public.parties pa) SELECT x.profile_id INTO v FROM c CROSS JOIN LATERAL (SELECT c.*) x;",
        [],
      ],
    ];

    const wrong: string[] = [];

    for (const [label, statement, tables] of cases) {
      const plain = statement
        .replace(/^PERFORM /, "SELECT ")
        .replace(/ INTO v\b/, "");

      const modes = [
        ["function", "function.sql", fn(statement), STATEMENT_LINE],
        ["statement", "statement.sql", `${plain}\n`, 1],
        [
          "code",
          "packages/api/src/q.ts",
          `export const q = sql\`${plain.replace(/;$/, "")}\`;\n`,
          1,
        ],
      ] as const;

      for (const [mode, file, text, line] of modes) {
        for (const columns of [CATALOG, null]) {
          const found = scanText(file, text, { columns }).map(
            (finding: Finding) =>
              `${finding.kind}@${finding.line} ${finding.table}`,
          );

          const wanted = tables.map((table) => `sql-column@${line} ${table}`);

          const right =
            tables.length === 0
              ? found.length === 0
              : wanted.every((each) => found.includes(each));

          if (!right) {
            wrong.push(
              `${label} ${mode} ${columns ? "catalog" : "no catalog"}: ${found.join(", ") || "none"}`,
            );
          }
        }
      }
    }

    expect(wrong).toEqual([]);
  });
});
