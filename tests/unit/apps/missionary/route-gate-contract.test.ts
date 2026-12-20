import { readFileSync } from "node:fs";
import { NextRequest } from "next/server";
import ts from "typescript";
import { afterEach, assert, describe, expect, it, vi } from "vitest";
import { MISSIONARY_ALLOWED_ROLES } from "../../../../apps/missionary/app/access";
import { proxy } from "../../../../apps/missionary/proxy";

const { isMissionaryRoleGatePublicPath, MISSIONARY_PUBLIC_ROUTES } =
  await import("../../../../apps/missionary/lib/route-policy");

/**
 * Every signed-in route in this app lives under the tenant in the page
 * address, and the edge decides membership in that tenant before the page
 * shell; `app/layout.tsx` repeats the gate behind it. The behaviour is
 * covered in `tests/unit/auth/middleware.test.ts` and
 * `middleware-tenant-address.test.ts`; these assertions cover the config
 * that decides whether the behaviour is reached at all.
 */
const file = "apps/missionary/lib/proxy-pipeline.ts";

const source = ts.createSourceFile(
  file,
  readFileSync(file, "utf-8"),
  ts.ScriptTarget.Latest,
  true,
);

function gateConfig() {
  const declarations = source.statements
    .filter(ts.isVariableStatement)
    .flatMap((statement) => [...statement.declarationList.declarations]);

  const call = declarations.find(
    (declaration) => declaration.name.getText() === "authProxy",
  )?.initializer;

  if (
    !call ||
    !ts.isCallExpression(call) ||
    call.expression.getText() !== "createAuthMiddleware" ||
    call.arguments.length !== 1
  ) {
    throw new Error("Expected the proxy's createAuthMiddleware call");
  }

  const [options] = call.arguments;

  if (!options || !ts.isObjectLiteralExpression(options)) {
    throw new Error("Expected the proxy's middleware options");
  }

  const properties = new Map<string, string>();

  for (const property of options.properties) {
    if (
      !ts.isPropertyAssignment(property) ||
      !ts.isIdentifier(property.name) ||
      properties.has(property.name.text)
    ) {
      throw new Error("Expected one explicit value for each option");
    }

    properties.set(property.name.text, property.initializer.getText());
  }

  return properties;
}

function importedFrom(name: string) {
  for (const statement of source.statements) {
    if (
      ts.isImportDeclaration(statement) &&
      ts.isStringLiteral(statement.moduleSpecifier)
    ) {
      const bindings = statement.importClause?.namedBindings;

      if (
        bindings &&
        ts.isNamedImports(bindings) &&
        bindings.elements.some(
          (element) => element.name.text === name && !element.propertyName,
        )
      ) {
        return statement.moduleSpecifier.text;
      }
    }
  }

  throw new Error(`Missing import ${name}`);
}

const options = gateConfig();
const unexpected: string[] = [];

async function visit(path: string) {
  vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
    unexpected.push(
      new URL(input instanceof Request ? input.url : input).pathname,
    );
    throw new Error("Unexpected visitor request");
  });

  return await proxy(
    new NextRequest(`http://localhost:4000${path}`, {
      headers: { host: "localhost:4000" },
    }),
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
  assert.deepEqual(unexpected.splice(0), []);
});

describe("missionary edge gate", () => {
  // Council round 1, A13: the entries the workspace has no page for went
  // (public site pages, a signing page, root files the matcher never runs
  // on); each one left lies outside the tenant segment. Only narrower: a
  // removed path now needs a signed-in person.
  it("keeps the proxy's public routes exactly (AL-2671 N4 2a adds the doorway's /auth/link)", () => {
    expect(MISSIONARY_PUBLIC_ROUTES).toEqual([
      "/auth/callback",
      "/register",
      "/forgot-password",
      "/invite",
      "/auth/link",
      "/api/auth/demo-account",
      "/no-access",
      "/boneyard",
    ]);
  });

  it.each([
    ["/login", true],
    ["/login/recovery", true],
    ["/register", true],
    ["/auth/callback", true],
    ["/forgot-password", true],
    ["/invite", true],
    ["/invite/selector-example", true],
    ["/no-access", true],
    ["/choose-organization", true],
    ["/api/example", true],
    ["/boneyard/capture", true],
    ["/", false],
    ["/donors", false],
    ["/settings", false],
    ["/login-history", false],
    ["/about", false],
    ["/checkout", false],
    ["/boneyard", false],
  ] as const)(
    "retains the role gate's existing early return for %s",
    (path, expected) => {
      expect(isMissionaryRoleGatePublicPath(path)).toBe(expected);
    },
  );

  it("does not list the dashboard home as public", async () => {
    // `packages/auth/middleware.ts` checks publicRoutes before authentication
    // and returns early, so an entry here silently cancels every check below it
    // -- an anonymous GET / would answer 200 with the dashboard frame.
    expect(
      MISSIONARY_PUBLIC_ROUTES,
      "The missionary dashboard must require sign-in",
    ).not.toContain("/");
    expect(
      options.get("publicRoutes"),
      "The missionary proxy must mount the public routes from its policy",
    ).toBe("[...MISSIONARY_PUBLIC_ROUTES]");
    expect(importedFrom("MISSIONARY_PUBLIC_ROUTES")).toBe("./route-policy");
    const response = await visit("/");
    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toContain("/login");
  });

  it("protects every route and enforces a role", () => {
    expect(
      options.get("protectedRoutePrefixes"),
      "The missionary role gate must cover every route",
    ).toBe('["/"]');
    expect(
      options.get("tenantAddress"),
      "The missionary role gate must use the tenant in the address",
    ).toBe("true");
    expect(importedFrom("createAuthMiddleware")).toBe("@asym/auth/middleware");
    expect(options.get("allowedRoles")).toBe("MISSIONARY_ALLOWED_ROLES");
    expect(importedFrom("MISSIONARY_ALLOWED_ROLES")).toBe("../app/access");
    expect(
      MISSIONARY_ALLOWED_ROLES,
      "The missionary role gate must allow only the missionary role",
    ).toEqual(["missionary"]);
    expect(
      options.get("resolveUserRole"),
      "The missionary role gate must resolve membership from the database",
    ).toBe("resolveUserRoleFromDatabase");
    expect(importedFrom("resolveUserRoleFromDatabase")).toBe(
      "@asym/auth/resolve-user-role",
    );
  });

  it("bounces a rejected visitor somewhere terminal", async () => {
    // With "/" protected, `unauthorizedRedirectTo: "/"` re-enters the failing
    // role check on every hop and ends in ERR_TOO_MANY_REDIRECTS.
    expect(
      options.get("unauthorizedRedirectTo"),
      "Rejected missionary visitors must land on /no-access",
    ).toBe('"/no-access"');
    const response = await visit("/no-access");
    expect(response.status).toBe(200);
    expect(response.headers.get("location")).toBeNull();
    expect(
      MISSIONARY_PUBLIC_ROUTES,
      "The missionary /no-access destination must be public",
    ).toContain("/no-access");
  });
});
