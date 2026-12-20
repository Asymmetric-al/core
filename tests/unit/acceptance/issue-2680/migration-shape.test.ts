import { readFileSync, readdirSync } from "node:fs";

import { describe, expect, it } from "vitest";

function capture(value: string | undefined) {
  if (value === undefined) {
    throw new Error("Missing required SQL capture");
  }

  return value;
}

const MIG = "supabase/migrations";

const normalized = (signature: string) =>
  signature.replaceAll(/\s+/g, "").replaceAll('"', "").toLowerCase();

const statements = (text: string) =>
  text
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("--"))
    .join("\n");

function grantsAfterHandOver(text: string) {
  const body = statements(text);
  const findings: string[] = [];

  const handOver =
    /ALTER\s+FUNCTION\s+([\w."]+\s*\([^)]*\))\s+OWNER\s+TO\s+tenant_guard\s*;/gi;

  for (const match of body.matchAll(handOver)) {
    const signature = normalized(capture(match[1]));
    const after = body.slice(match.index + match[0].length);

    const touch =
      /(GRANT|REVOKE)\s[^;]*?\sON\s+FUNCTION\s+([\w."]+\s*\([^)]*\))/gi;

    for (const later of after.matchAll(touch)) {
      if (normalized(capture(later[2])) === signature) {
        findings.push(`${capture(later[1]).toUpperCase()} after ${signature}`);
      }
    }
  }

  if (/EXECUTE[^;]*OWNER\s+TO\s+tenant_guard/i.test(body)) {
    findings.push("a hand-over built at run time");
  }

  return findings;
}

function stripSqlForBracketCheck(sql: string) {
  let out = "";
  let i = 0;
  const n = sql.length;

  while (i < n) {
    const ch = sql[i];
    const next = sql[i + 1];

    if (ch === "-" && next === "-") {
      while (i < n && sql[i] !== "\n") {
        i += 1;
      }

      continue;
    }

    if (ch === "/" && next === "*") {
      let depth = 1;
      i += 2;

      while (i < n && depth > 0) {
        if (sql[i] === "/" && sql[i + 1] === "*") {
          depth += 1;
          i += 2;
        } else if (sql[i] === "*" && sql[i + 1] === "/") {
          depth -= 1;
          i += 2;
        } else {
          if (sql[i] === "\n") {
            out += "\n";
          }

          i += 1;
        }
      }

      out += " ";
      continue;
    }

    if (ch === "'") {
      const escapes =
        /[eE]/.test(sql[i - 1] ?? "") &&
        !/[A-Za-z0-9_$]/.test(sql[i - 2] ?? "");

      i += 1;

      while (i < n) {
        if (escapes && sql[i] === "\\") {
          if (sql[i + 1] === "\n") {
            out += "\n";
          }

          i += 2;
        } else if (sql[i] === "'" && sql[i + 1] === "'") {
          i += 2;
        } else if (sql[i] === "'") {
          i += 1;
          break;
        } else {
          if (sql[i] === "\n") {
            out += "\n";
          }

          i += 1;
        }
      }

      out += "''";
      continue;
    }

    if (ch === "$") {
      const rest = sql.slice(i);
      const tagMatch = /^\$(?:[A-Za-z_][A-Za-z0-9_]*)?\$/.exec(rest);

      if (tagMatch) {
        const tag = tagMatch[0];
        const end = sql.indexOf(tag, i + tag.length);

        if (end !== -1) {
          const body = sql.slice(i, end + tag.length);

          for (const char of body) {
            if (char === "\n") {
              out += "\n";
            }
          }

          out += " ";
          i = end + tag.length;
          continue;
        }
      }
    }

    out += ch;
    i += 1;
  }

  return out;
}

function missingTenantGuardCreateBrackets(text: string): string[] {
  const cleaned = stripSqlForBracketCheck(text);
  const findings: string[] = [];
  let grantees = new Set<string>();
  let inTenantGuardRole = false;
  let grantLine = 1;

  let transactionStart: { grantees: Set<string>; grantLine: number } | null =
    null;

  const savepoints: {
    name: string;
    grantees: Set<string>;
    inTenantGuardRole: boolean;
    grantLine: number;
  }[] = [];

  const normalizeSavepointName = (raw: string) => {
    const name = raw.trim();

    return name.startsWith('"')
      ? name.slice(1, -1).replaceAll('""', '"')
      : name.toLowerCase();
  };

  const normalizeIdentifierList = (raw: string) =>
    raw.split(",").map((part) => normalizeSavepointName(part));

  const schemaCreateChange = (statement: string) => {
    const match =
      /^(GRANT|REVOKE)\s+(GRANT\s+OPTION\s+FOR\s+)?([\s\S]+?)\s+ON\s+SCHEMA\s+([\s\S]+?)\s+(?:TO|FROM)\s+([\s\S]+)$/i.exec(
        statement,
      );

    if (!match) {
      return null;
    }

    const privileges = capture(match[3])
      .split(",")
      .map((privilege) =>
        privilege.trim().replaceAll(/\s+/g, " ").toLowerCase(),
      );

    const touchesCreate = privileges.some(
      (privilege) =>
        privilege === "create" ||
        privilege === "all" ||
        privilege === "all privileges",
    );

    const schemas = normalizeIdentifierList(capture(match[4]));

    const roles = normalizeIdentifierList(
      capture(match[5]).replaceAll(
        /\s+(?:WITH\s+GRANT\s+OPTION|GRANTED\s+BY\s+\S+|CASCADE|RESTRICT)\b/gi,
        "",
      ),
    );

    if (!touchesCreate || !schemas.includes("tenant_guard")) {
      return null;
    }

    const isGrant = capture(match[1]).toUpperCase() === "GRANT";

    if (!isGrant && match[2]) {
      return null;
    }

    return {
      isGrant,
      roles: roles.filter(
        (role) => role === "public" || role === "tenant_guard",
      ),
    };
  };

  let start = 0;
  let line = 1;
  let stmtLine = 1;
  const parsedStatements: { text: string; line: number }[] = [];

  for (let i = 0; i < cleaned.length; i += 1) {
    const ch = cleaned[i];

    if (ch === ";") {
      const raw = cleaned.slice(start, i);

      if (raw.trim() !== "") {
        parsedStatements.push({ text: raw.trim(), line: stmtLine });
      }

      start = i + 1;
      stmtLine = line;
    } else if (ch === "\n") {
      line += 1;

      if (cleaned.slice(start, i + 1).trim() === "") {
        stmtLine = line;
      }
    }
  }

  const tail = cleaned.slice(start).trim();

  if (tail !== "") {
    parsedStatements.push({ text: tail, line: stmtLine });
  }

  for (const stmt of parsedStatements) {
    const createChange = schemaCreateChange(stmt.text);

    if (createChange) {
      if (grantees.size === 0) {
        grantLine = stmt.line;
      }

      for (const role of createChange.roles) {
        if (createChange.isGrant) {
          grantees.add(role);
        } else {
          grantees.delete(role);
        }
      }

      continue;
    }

    if (/^SET\s+(?:LOCAL\s+)?ROLE\s+"?tenant_guard"?$/i.test(stmt.text)) {
      inTenantGuardRole = true;
      continue;
    }

    if (
      /^RESET\s+ROLE$/i.test(stmt.text) ||
      /^SET\s+(?:LOCAL\s+)?ROLE\s+/i.test(stmt.text)
    ) {
      inTenantGuardRole = false;
      continue;
    }

    const savepointMatch =
      /^SAVEPOINT\s+((?:"(?:[^"]|"")+")|[A-Za-z_][A-Za-z0-9_$]*)$/i.exec(
        stmt.text,
      );

    if (savepointMatch) {
      savepoints.push({
        name: normalizeSavepointName(capture(savepointMatch[1])),
        grantees: new Set(grantees),
        inTenantGuardRole,
        grantLine,
      });
      continue;
    }

    const releaseMatch =
      /^RELEASE(?:\s+SAVEPOINT)?\s+((?:"(?:[^"]|"")+")|[A-Za-z_][A-Za-z0-9_$]*)$/i.exec(
        stmt.text,
      );

    if (releaseMatch) {
      const target = normalizeSavepointName(capture(releaseMatch[1]));

      for (let idx = savepoints.length - 1; idx >= 0; idx -= 1) {
        if (savepoints[idx]?.name === target) {
          savepoints.length = idx;
          break;
        }
      }

      continue;
    }

    const rollbackToMatch =
      /^ROLLBACK(?:\s+(?:WORK|TRANSACTION))?\s+TO(?:\s+SAVEPOINT)?\s+((?:"(?:[^"]|"")+")|[A-Za-z_][A-Za-z0-9_$]*)$/i.exec(
        stmt.text,
      );

    if (rollbackToMatch) {
      const target = normalizeSavepointName(capture(rollbackToMatch[1]));

      for (let idx = savepoints.length - 1; idx >= 0; idx -= 1) {
        const snapshot = savepoints[idx];

        if (snapshot?.name === target) {
          grantees = new Set(snapshot.grantees);
          inTenantGuardRole = snapshot.inTenantGuardRole;
          grantLine = snapshot.grantLine;
          savepoints.length = idx + 1;
          break;
        }
      }

      continue;
    }

    if (
      /^(?:ROLLBACK|ABORT)(?:\s+(?:WORK|TRANSACTION))?(?:\s+AND\s+(?:NO\s+)?CHAIN)?$/i.test(
        stmt.text,
      )
    ) {
      if (transactionStart) {
        grantees = new Set(transactionStart.grantees);
        grantLine = transactionStart.grantLine;
        inTenantGuardRole = false;
      }

      transactionStart = /\bAND\s+CHAIN$/i.test(stmt.text)
        ? { grantees: new Set(grantees), grantLine }
        : null;
      savepoints.length = 0;
      continue;
    }

    if (/^(?:BEGIN|START\s+TRANSACTION)\b/i.test(stmt.text)) {
      transactionStart ??= { grantees: new Set(grantees), grantLine };
      continue;
    }

    if (
      /^(?:COMMIT|END)(?:\s+(?:WORK|TRANSACTION))?(?:\s+AND\s+(?:NO\s+)?CHAIN)?$/i.test(
        stmt.text,
      )
    ) {
      if (grantees.size > 0) {
        findings.push(
          `line ${grantLine}: dangling CREATE privilege on schema tenant_guard at COMMIT`,
        );
        grantees.clear();
      }

      inTenantGuardRole = false;
      transactionStart = /\bAND\s+CHAIN$/i.test(stmt.text)
        ? { grantees: new Set(grantees), grantLine }
        : null;
      savepoints.length = 0;
      continue;
    }

    const alterOwner =
      /^ALTER\s+FUNCTION\s+((?:"?[A-Za-z_][A-Za-z0-9_]*"?\s*\.\s*)?"?[A-Za-z_][A-Za-z0-9_]*"?\s*\([^)]*\))\s+OWNER\s+TO\s+"?tenant_guard"?$/i.exec(
        stmt.text,
      );

    if (alterOwner && grantees.size === 0) {
      findings.push(
        `line ${stmt.line}: unbracketed ALTER FUNCTION ${alterOwner[1]} OWNER TO tenant_guard`,
      );
      continue;
    }

    const roleCreate =
      /^CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+("?tenant_guard"?\s*\.\s*"?[A-Za-z_][A-Za-z0-9_]*"?)/i.exec(
        stmt.text,
      );

    if (roleCreate && inTenantGuardRole && grantees.size === 0) {
      findings.push(
        `line ${stmt.line}: unbracketed role-owned CREATE FUNCTION ${roleCreate[1]}`,
      );
    }
  }

  if (grantees.size > 0) {
    findings.push(
      `line ${grantLine}: dangling CREATE privilege on schema tenant_guard at EOF`,
    );
  }

  return findings;
}

function unbracketedTenantGuardHandOvers(text: string) {
  const body = statements(text);

  const events: (
    | { pos: number; kind: "grant" }
    | { pos: number; kind: "revoke" }
    | { pos: number; kind: "owner"; sig: string }
  )[] = [];

  for (const m of body.matchAll(
    /GRANT\s+CREATE\s+ON\s+SCHEMA\s+"?tenant_guard"?\s+TO\s+"?tenant_guard"?\s*;/gi,
  )) {
    events.push({ pos: m.index, kind: "grant" });
  }

  for (const m of body.matchAll(
    /REVOKE\s+CREATE\s+ON\s+SCHEMA\s+"?tenant_guard"?\s+FROM\s+"?tenant_guard"?\s*;/gi,
  )) {
    events.push({ pos: m.index, kind: "revoke" });
  }

  for (const m of body.matchAll(
    /ALTER\s+FUNCTION\s+([\w."]+\s*\([^)]*\))\s+OWNER\s+TO\s+"?tenant_guard"?\s*;/gi,
  )) {
    events.push({
      pos: m.index,
      kind: "owner",
      sig: normalized(capture(m[1])),
    });
  }

  events.sort((a, b) => a.pos - b.pos);
  const findings: string[] = [];
  let createGranted = false;

  for (const event of events) {
    if (event.kind === "grant") {
      createGranted = true;
    } else if (event.kind === "revoke") {
      createGranted = false;
    } else if (!createGranted) {
      findings.push(`unbracketed OWNER TO tenant_guard on ${event.sig}`);
    }
  }

  if (createGranted) {
    findings.push(
      "missing REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard",
    );
  }

  return findings;
}

describe("AL-2680 WP7 pull request 1, fix round: the review migration's shape", () => {
  it("S9: no migration grants or revokes a function after handing it to tenant_guard, or hands one over at run time, since on the hosted database postgres is not a superuser and those statements do nothing", () => {
    const files = readdirSync(MIG).filter((f) => /^\d{14}_.+\.sql$/.test(f));

    const findings = files.flatMap((file) =>
      grantsAfterHandOver(readFileSync(`${MIG}/${file}`, "utf-8")).map(
        (finding) => `${file}: ${finding}`,
      ),
    );

    expect(findings).toEqual([]);
  });

  it("S9: the check finds a grant after the hand-over and a hand-over at run time", () => {
    expect(
      grantsAfterHandOver(`ALTER FUNCTION tenant_guard.f(UUID) OWNER TO tenant_guard;
GRANT EXECUTE ON FUNCTION tenant_guard.f(uuid) TO authenticated;`),
    ).toEqual(["GRANT after tenant_guard.f(uuid)"]);
    expect(
      grantsAfterHandOver(`REVOKE ALL ON FUNCTION tenant_guard.f(UUID) FROM PUBLIC;
ALTER FUNCTION tenant_guard.f(UUID) OWNER TO tenant_guard;`),
    ).toEqual([]);
    expect(
      grantsAfterHandOver(
        "DO $$ BEGIN EXECUTE format('ALTER FUNCTION %s OWNER TO tenant_guard', 'x'); END $$;",
      ),
    ).toEqual(["a hand-over built at run time"]);
  });

  it("B1 (AL-2677): every forward migration bracketing ALTER FUNCTION ... OWNER TO tenant_guard grants CREATE ON SCHEMA tenant_guard TO tenant_guard before and revokes it immediately after", () => {
    const files = readdirSync(MIG).filter((f) => /^\d{14}_.+\.sql$/.test(f));

    const findings = files.flatMap((file) =>
      unbracketedTenantGuardHandOvers(
        readFileSync(`${MIG}/${file}`, "utf-8"),
      ).map((finding) => `${file}: ${finding}`),
    );

    expect(findings).toEqual([]);
  });

  it("B1 (AL-2677): the tenant_guard CREATE bracket check rejects missing GRANT, missing REVOKE, and out-of-order brackets", () => {
    expect(
      unbracketedTenantGuardHandOvers(
        "ALTER FUNCTION tenant_guard.cmd(UUID) OWNER TO tenant_guard;",
      ),
    ).toEqual(["unbracketed OWNER TO tenant_guard on tenant_guard.cmd(uuid)"]);
    expect(
      unbracketedTenantGuardHandOvers(`GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
ALTER FUNCTION tenant_guard.cmd(UUID) OWNER TO tenant_guard;`),
    ).toEqual([
      "missing REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard",
    ]);
    expect(
      unbracketedTenantGuardHandOvers(`GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;
ALTER FUNCTION tenant_guard.cmd(UUID) OWNER TO tenant_guard;`),
    ).toEqual(["unbracketed OWNER TO tenant_guard on tenant_guard.cmd(uuid)"]);
    expect(
      unbracketedTenantGuardHandOvers(`GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
ALTER FUNCTION tenant_guard.cmd(UUID) OWNER TO tenant_guard;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;`),
    ).toEqual([]);
  });

  it("S3: the review migration's Down names every function it creates, and its first statements lock the tables in the live order before it alters posts", () => {
    const file = readdirSync(MIG).find((f) => f.endsWith("_wp7_1_review.sql"));
    const text = readFileSync(`${MIG}/${file}`, "utf-8");
    const header = text.slice(0, text.indexOf("\nBEGIN;"));
    const down = header.slice(header.indexOf("-- Down"));

    const created = [
      ...statements(text).matchAll(
        /CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+([\w.]+)\s*\(/gi,
      ),
    ].map((m) => capture(m[1]));

    expect(created.length).toBeGreaterThanOrEqual(15);
    const downText = down.replaceAll("--", " ").replaceAll(/\s+/g, " ");
    expect(created.filter((name) => !downText.includes(name))).toEqual([]);

    const body = statements(text.slice(text.indexOf("\nBEGIN;")));

    const opening = body
      .split(";")
      .map((s) => s.replaceAll(/\s+/g, " ").trim())
      .filter(Boolean)
      .slice(0, 4);

    expect(opening).toEqual([
      "BEGIN",
      "SET LOCAL lock_timeout = '5s'",
      "LOCK TABLE public.tenants, public.missionaries, public.parties IN SHARE ROW EXCLUSIVE MODE",
      "LOCK TABLE public.posts IN ACCESS EXCLUSIVE MODE",
    ]);
  });

  it("S3: the post tables' migration takes its locks, tenants first, before its preflight", () => {
    const file = readdirSync(MIG).find((f) =>
      f.endsWith("_wp7_1_post_children.sql"),
    );

    const text = readFileSync(`${MIG}/${file}`, "utf-8");
    const body = statements(text.slice(text.indexOf("\nBEGIN;")));

    const opening = body
      .split(";")
      .map((s) => s.replaceAll(/\s+/g, " ").trim())
      .filter(Boolean)
      .slice(0, 4);

    expect(opening).toEqual([
      "BEGIN",
      "SET LOCAL lock_timeout = '5s'",
      "LOCK TABLE public.tenants IN SHARE ROW EXCLUSIVE MODE",
      "LOCK TABLE public.posts, public.post_likes, public.post_prayers, public.post_fires, public.post_comments IN ACCESS EXCLUSIVE MODE",
    ]);
    expect(body.indexOf("LOCK TABLE public.posts")).toBeLessThan(
      body.indexOf("DO $$"),
    );
  });

  it("hosted tenant_guard CREATE bracket: every forward migration brackets ALTER FUNCTION ... OWNER TO tenant_guard and role-owned tenant_guard function creation with GRANT/REVOKE CREATE ON SCHEMA tenant_guard", () => {
    const files = readdirSync(MIG).filter((f) => /^\d{14}_.+\.sql$/.test(f));

    const findings = files.flatMap((file) =>
      missingTenantGuardCreateBrackets(
        readFileSync(`${MIG}/${file}`, "utf-8"),
      ).map((finding) => `${file}: ${finding}`),
    );

    expect(findings).toEqual([]);
  });

  it("hosted tenant_guard CREATE bracket: catches unbracketed OWNER TO tenant_guard, unbracketed role-owned CREATE, and dangling CREATE privileges", () => {
    expect(
      missingTenantGuardCreateBrackets(
        "BEGIN;\nALTER FUNCTION tenant_guard.foo() OWNER TO tenant_guard;\nCOMMIT;",
      ),
    ).toEqual([expect.stringContaining("ALTER FUNCTION tenant_guard.foo()")]);

    expect(
      missingTenantGuardCreateBrackets(
        [
          "BEGIN;",
          "GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;",
          "ALTER FUNCTION tenant_guard.foo() OWNER TO tenant_guard;",
          "COMMIT;",
        ].join("\n"),
      ),
    ).toEqual([expect.stringContaining("dangling CREATE")]);

    expect(
      missingTenantGuardCreateBrackets(
        [
          "BEGIN;",
          "SET LOCAL ROLE tenant_guard;",
          "CREATE OR REPLACE FUNCTION tenant_guard.foo() RETURNS void LANGUAGE sql AS $$ SELECT 1 $$;",
          "RESET ROLE;",
          "COMMIT;",
        ].join("\n"),
      ),
    ).toEqual([expect.stringContaining("tenant_guard.foo")]);

    expect(
      missingTenantGuardCreateBrackets(
        [
          "BEGIN;",
          "GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;",
          "ALTER FUNCTION tenant_guard.foo() OWNER TO tenant_guard;",
          "REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;",
          "COMMIT;",
        ].join("\n"),
      ),
    ).toEqual([]);

    expect(
      missingTenantGuardCreateBrackets(
        [
          "BEGIN;",
          "GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;",
          "SET LOCAL ROLE tenant_guard;",
          "CREATE OR REPLACE FUNCTION tenant_guard.foo() RETURNS void LANGUAGE sql AS $$ SELECT 1 $$;",
          "RESET ROLE;",
          "REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;",
          "COMMIT;",
        ].join("\n"),
      ),
    ).toEqual([]);

    expect(
      missingTenantGuardCreateBrackets(
        [
          "BEGIN;",
          "GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;",
          "SAVEPOINT sp_after_grant;",
          "ALTER FUNCTION tenant_guard.foo() OWNER TO tenant_guard;",
          "REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;",
          "ROLLBACK TO SAVEPOINT sp_after_grant;",
          "COMMIT;",
        ].join("\n"),
      ),
    ).toEqual([expect.stringContaining("dangling CREATE")]);

    expect(
      missingTenantGuardCreateBrackets(
        [
          "BEGIN;",
          "GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;",
          "SAVEPOINT sp_short;",
          "REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;",
          "ROLLBACK TO sp_short;",
          "COMMIT;",
        ].join("\n"),
      ),
    ).toEqual([expect.stringContaining("dangling CREATE")]);

    expect(
      missingTenantGuardCreateBrackets(
        [
          "BEGIN;",
          "SAVEPOINT sp_before_grant;",
          "GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;",
          "ROLLBACK TO SAVEPOINT sp_before_grant;",
          "COMMIT;",
        ].join("\n"),
      ),
    ).toEqual([]);
  });

  it.each([
    ["PUBLIC", "tenant_guard"],
    ["tenant_guard", "PUBLIC"],
  ])(
    "revoking CREATE from %s leaves the grant to %s in place",
    (revoked, retained) => {
      const sql = [
        "BEGIN;",
        "GRANT CREATE ON SCHEMA tenant_guard TO PUBLIC, tenant_guard;",
        `REVOKE CREATE ON SCHEMA tenant_guard FROM ${revoked};`,
        "COMMIT;",
      ].join("\n");

      expect(missingTenantGuardCreateBrackets(sql), retained).toEqual([
        expect.stringContaining("dangling CREATE"),
      ]);
      expect(
        missingTenantGuardCreateBrackets(
          sql.replace(
            "COMMIT;",
            `REVOKE CREATE ON SCHEMA tenant_guard FROM ${retained}; COMMIT;`,
          ),
        ),
      ).toEqual([]);
    },
  );

  it("starts a fresh rollback snapshot after AND CHAIN", () => {
    const grant = "GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;";
    expect(
      missingTenantGuardCreateBrackets(
        ["BEGIN;", grant, "ROLLBACK AND CHAIN;", grant, "ROLLBACK;"].join("\n"),
      ),
    ).toEqual([]);
  });

  it("hosted tenant_guard CREATE bracket (AL-2671 lane A3, item 4): a ROLLBACK undoes only what its own open transaction did, so a grant committed before it still dangles", () => {
    expect(
      missingTenantGuardCreateBrackets(
        [
          "GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;",
          "ROLLBACK;",
        ].join("\n"),
      ),
    ).toEqual([
      expect.stringContaining(
        "dangling CREATE privilege on schema tenant_guard at EOF",
      ),
    ]);
    expect(
      missingTenantGuardCreateBrackets(
        [
          "GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;",
          "BEGIN;",
          "REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;",
          "ROLLBACK;",
        ].join("\n"),
      ),
    ).toEqual([
      expect.stringContaining(
        "dangling CREATE privilege on schema tenant_guard at EOF",
      ),
    ]);
    expect(
      missingTenantGuardCreateBrackets(
        [
          "BEGIN;",
          "GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;",
          "ROLLBACK;",
        ].join("\n"),
      ),
    ).toEqual([]);
  });

  it('hosted tenant_guard CREATE bracket (AL-2671 lane A3, item 17): a quoted savepoint name keeps its case, so ROLLBACK TO a does not stop at SAVEPOINT "A"', () => {
    expect(
      missingTenantGuardCreateBrackets(
        [
          "BEGIN;",
          "GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;",
          "SAVEPOINT a;",
          "REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;",
          'SAVEPOINT "A";',
          "ROLLBACK TO a;",
          "COMMIT;",
        ].join("\n"),
      ),
    ).toEqual([
      expect.stringContaining(
        "dangling CREATE privilege on schema tenant_guard at COMMIT",
      ),
    ]);
    expect(
      missingTenantGuardCreateBrackets(
        [
          "BEGIN;",
          'SAVEPOINT "Sp";',
          "GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;",
          "SAVEPOINT sp;",
          'ROLLBACK TO "Sp";',
          "COMMIT;",
        ].join("\n"),
      ),
    ).toEqual([]);
  });

  it("hosted tenant_guard CREATE bracket (AL-2671 lane A3, item 18): GRANT and REVOKE of ALL PRIVILEGES, or of a list holding CREATE, move the CREATE bit; REVOKE GRANT OPTION FOR does not", () => {
    expect(
      missingTenantGuardCreateBrackets(
        [
          "BEGIN;",
          "GRANT ALL PRIVILEGES ON SCHEMA tenant_guard TO tenant_guard;",
          "ALTER FUNCTION tenant_guard.foo() OWNER TO tenant_guard;",
          "COMMIT;",
        ].join("\n"),
      ),
    ).toEqual([
      expect.stringContaining(
        "dangling CREATE privilege on schema tenant_guard at COMMIT",
      ),
    ]);
    expect(
      missingTenantGuardCreateBrackets(
        [
          "BEGIN;",
          "GRANT USAGE, CREATE ON SCHEMA tenant_guard TO tenant_guard;",
          "ALTER FUNCTION tenant_guard.foo() OWNER TO tenant_guard;",
          "REVOKE ALL PRIVILEGES ON SCHEMA tenant_guard FROM tenant_guard;",
          "COMMIT;",
        ].join("\n"),
      ),
    ).toEqual([]);
    expect(
      missingTenantGuardCreateBrackets(
        [
          "BEGIN;",
          "GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;",
          "ALTER FUNCTION tenant_guard.foo() OWNER TO tenant_guard;",
          "REVOKE ALL ON SCHEMA tenant_guard FROM tenant_guard;",
          "COMMIT;",
        ].join("\n"),
      ),
    ).toEqual([]);
    expect(
      missingTenantGuardCreateBrackets(
        [
          "BEGIN;",
          "GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;",
          "ALTER FUNCTION tenant_guard.foo() OWNER TO tenant_guard;",
          "REVOKE GRANT OPTION FOR CREATE ON SCHEMA tenant_guard FROM tenant_guard;",
          "COMMIT;",
        ].join("\n"),
      ),
    ).toEqual([
      expect.stringContaining(
        "dangling CREATE privilege on schema tenant_guard at COMMIT",
      ),
    ]);
  });
});
