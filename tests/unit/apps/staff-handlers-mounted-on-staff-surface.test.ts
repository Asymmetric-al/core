import { existsSync, readFileSync } from "node:fs";
import nodePath from "node:path";
import { fileURLToPath } from "node:url";

import { globSync } from "glob";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { isObject, isString } from "../helpers/workflow-values";
import {
  CAPABILITY_BUNDLES,
  ROLE_DEFAULT_BUNDLES,
} from "../../../packages/auth/capabilities";

/**
 * Council round 1 on WP2a, F9: a handler is mounted where someone can pass
 * its check.
 *
 * Each app's proxy fixes the role class of every request (plan 5.1): staff in
 * Mission Control, donor in the donor app, missionary in the missionary
 * workspace. A capability comes only from the row the request acts under:
 * donor rows hold none (the registry's `member:donor` grants no bundle), and
 * missionary rows hold `missionary_partners` (`partners.add`, AL-2678), which no
 * staff subject holds; the tenant-administrator flag lives
 * only on a staff row. So a route whose handler requires a capability its
 * app's class cannot hold, or the flag outside Mission Control, can never be
 * used: the outbox catch-up for stuck donation saga work was such a route,
 * mounted only in the donor app.
 *
 * For every route file of the three product apps, this reads the route and
 * the modules it imports (two levels, through re-exports and package
 * exports) for capability and administrator checks, and compares them with
 * what the app's class can hold, computed from the registry.
 */

const root = fileURLToPath(new URL("../../../", import.meta.url));
const APPS = ["admin", "donor", "missionary"] as const;

type App = (typeof APPS)[number];

type RoleClass = "staff" | "donor" | "missionary";

const EXT = [".ts", ".tsx", ".js", ".mjs"];

const CROSS_SURFACE_MEDIA_ROUTES = new Set([
  "apps/donor/app/api/media/[assetId]/route.ts",
  "apps/missionary/app/api/media/[assetId]/route.ts",
]);

const PROXY_OPTIONS: Record<App, string> = {
  admin: "apps/admin/lib/proxy-pipeline.ts",
  donor: "apps/donor/proxy.ts",
  missionary: "apps/missionary/lib/proxy-pipeline.ts",
};

function proxyClass(app: App): RoleClass {
  const file = PROXY_OPTIONS[app];
  const text = readFileSync(nodePath.join(root, file), "utf-8");
  const role = /roleClass:\s*["'](staff|donor|missionary)["']/.exec(text)?.[1];

  if (role !== "staff" && role !== "donor" && role !== "missionary") {
    throw new Error(`${file} names no role class`);
  }

  return role;
}

/** Capabilities a row of the class can hold, from the registry. */
function holdable(roleClass: RoleClass): Set<string> {
  const subjects = Object.entries(ROLE_DEFAULT_BUNDLES).filter(([subject]) =>
    roleClass === "staff"
      ? subject.startsWith("staff:") || subject === "tenant_admin"
      : subject === `member:${roleClass}`,
  );

  const capabilities = new Set<string>();

  for (const [, bundles] of subjects) {
    for (const bundle of bundles) {
      for (const capability of CAPABILITY_BUNDLES[bundle]) {
        capabilities.add(capability);
      }
    }
  }

  return capabilities;
}

const manifestSchema = z.object({
  name: z.string().optional(),
  exports: z.union([z.string(), z.record(z.string(), z.unknown())]).nullish(),
});

function exportTarget(value: unknown): string | null {
  if (isString(value)) {
    return value;
  }

  if (isObject(value)) {
    const conditions = new Map(Object.entries(value));

    for (const key of ["import", "default", "require", "types"]) {
      const target = exportTarget(conditions.get(key));

      if (target) {
        return target;
      }
    }
  }

  return null;
}

const packages = new Map<
  string,
  { dir: string; exports: Map<string, string> }
>();

for (const manifest of globSync("packages/*/package.json", { cwd: root })) {
  const json = manifestSchema.parse(
    JSON.parse(readFileSync(nodePath.join(root, manifest), "utf-8")),
  );

  if (!json.name) {
    continue;
  }

  const exports = new Map<string, string>();

  if (isString(json.exports)) {
    exports.set(".", json.exports);
  } else {
    for (const [key, value] of Object.entries(json.exports ?? {})) {
      const target = exportTarget(value);

      if (target) {
        exports.set(key, target);
      }
    }
  }

  packages.set(json.name, { dir: nodePath.dirname(manifest), exports });
}

function resolveFile(base: string): string | null {
  for (const candidate of [
    base,
    ...EXT.map((e) => base + e),
    ...EXT.map((e) => nodePath.join(base, `index${e}`)),
  ]) {
    if (
      EXT.some((e) => candidate.endsWith(e)) &&
      existsSync(nodePath.join(root, candidate))
    ) {
      return candidate.replaceAll("\\", "/");
    }
  }

  return null;
}

function resolveImport(from: string, specifier: string): string | null {
  if (specifier.startsWith(".")) {
    return resolveFile(nodePath.join(nodePath.dirname(from), specifier));
  }

  if (specifier.startsWith("@/")) {
    const app = /^apps\/([^/]+)\//.exec(from)?.[1];

    return app
      ? resolveFile(nodePath.join("apps", app, specifier.slice(2)))
      : null;
  }

  const parts = specifier.split("/");

  const name = parts.slice(0, specifier.startsWith("@") ? 2 : 1).join("/");

  const pkg = packages.get(name);

  if (!pkg) {
    return null;
  }

  const target = pkg.exports.get(`.${specifier.slice(name.length)}`);

  return target ? resolveFile(nodePath.join(pkg.dir, target)) : null;
}

function importsOf(file: string): string[] {
  const text = readFileSync(nodePath.join(root, file), "utf-8");

  const imports: string[] = [];

  for (const match of text.matchAll(
    /(?:import|export)\s[^;]*?from\s+["']([^"']+)["']/g,
  )) {
    if (/^(?:import|export)\s+type\s/.test(match[0])) {
      continue;
    }

    const target = resolveImport(file, z.string().parse(match[1]));

    if (target !== null) {
      imports.push(target);
    }
  }

  return imports;
}

/** The route and what it imports, two levels deep. */
function handlerSources(route: string): string[] {
  const seen = new Set([route]);
  let level = [route];

  for (let depth = 0; depth < 2; depth++) {
    level = level.flatMap(importsOf).filter((f) => !seen.has(f));

    for (const f of level) {
      seen.add(f);
    }
  }

  return [...seen];
}

/**
 * The checks the files make. `packages/auth` defines the checks and requires
 * nothing itself, and `withOperation` applies only the options each caller
 * passes, which are read at the call site; neither is read. A definition
 * elsewhere is not a call.
 */
const DEFINES_CHECKS = (file: string) =>
  file.startsWith("packages/auth/") ||
  file === "packages/api/src/shared/with-operation.ts";

function requirements(files: string[]) {
  const capabilities = new Set<string>();
  let administrator = false;

  for (const file of files) {
    if (DEFINES_CHECKS(file)) {
      continue;
    }

    const text = readFileSync(nodePath.join(root, file), "utf-8").replaceAll(
      /function\s+(?:requireTenantAdministrator|isTenantAdministrator|requireCapability|hasContextCapability)\s*\(/g,
      "function definition(",
    );

    for (const m of text.matchAll(
      /(?:requireCapability|hasContextCapability)\(\s*[\w.]+\s*,\s*["']([^"']+)["']/g,
    )) {
      capabilities.add(z.string().parse(m[1]));
    }

    for (const m of text.matchAll(/\bcapability:\s*["']([^"']+)["']/g)) {
      capabilities.add(z.string().parse(m[1]));
    }

    if (
      /requireTenantAdministrator\(|isTenantAdministrator\(|tenantAdministrator:\s*true/.test(
        text,
      )
    ) {
      administrator = true;
    }
  }

  return { capabilities, administrator };
}

function passesStaffOptionsToGetAuthContext(text: string): boolean {
  return (
    /staffAuthOptions:\s*AuthContextOptions\s*=\s*\{\s*roleClass:\s*["']staff["']/.test(
      text,
    ) &&
    /\.readAuth\(\s*request,\s*staffAuthOptions\s*\)/.test(text) &&
    /\breadAuth:\s*getAuthContext\b/.test(text)
  );
}

function unreachableChecks() {
  const findings: string[] = [];

  for (const app of APPS) {
    const roleClass = proxyClass(app);
    const canHold = holdable(roleClass);

    for (const route of globSync(`apps/${app}/app/**/route.{ts,tsx}`, {
      cwd: root,
    }).map((p) => p.replaceAll("\\", "/"))) {
      const { capabilities, administrator } = requirements(
        handlerSources(route),
      );

      if (
        CROSS_SURFACE_MEDIA_ROUTES.has(route) &&
        !administrator &&
        capabilities.size === 1 &&
        capabilities.has("web_studio.edit")
      ) {
        continue;
      }

      const beyond = [...capabilities].filter((c) => !canHold.has(c));

      if (beyond.length > 0) {
        findings.push(
          `${route} (${roleClass}) requires ${beyond.sort().join(", ")}`,
        );
      }

      if (administrator && roleClass !== "staff") {
        findings.push(
          `${route} (${roleClass}) requires the tenant-administrator flag`,
        );
      }
    }
  }

  return findings.sort();
}

describe("staff handlers are mounted on the staff surface (AL-2675 F9)", () => {
  it("reads each app's role class from its proxy and the classes' capabilities from the registry (D-18, AL-2678 WP5 rest: a missionary holds partners.add; AL-1137: and field_accounts.view_own; AL-1184: and expenses.submit_own)", () => {
    expect(APPS.map(proxyClass)).toEqual(["staff", "donor", "missionary"]);
    expect(holdable("staff").has("admin.gifts.manage")).toBe(true);
    expect(holdable("donor").size).toBe(0);
    expect([...holdable("missionary")]).toEqual([
      "partners.add",
      "field_accounts.view_own",
      "expenses.submit_own",
    ]);
  });

  it("mounts no handler where the app's class cannot pass its capability or administrator check", () => {
    expect(unreachableChecks()).toEqual([]);
  });

  it("mounts GraphQL nowhere (D-18, AL-2677 WP4b PR 9: D-07 retires the donor GraphQL endpoint, the one route that reached the handler)", () => {
    const graphql = new Set([
      "packages/graphql/index.ts",
      "packages/graphql/handler.ts",
    ]);

    const routes = globSync("apps/*/app/**/route.{ts,tsx,js,mjs}", {
      cwd: root,
    }).map((p) => p.replaceAll("\\", "/"));

    expect(routes.length).toBeGreaterThan(100);
    expect(
      routes
        .filter((route) => handlerSources(route).some((f) => graphql.has(f)))
        .sort(),
    ).toEqual([]);
  });

  it.each(["route.ts", "[requestId]/route.ts"])(
    "mounts follower decisions only in the missionary workspace: %s",
    (file) => {
      expect(
        existsSync(
          nodePath.join(
            root,
            "apps/missionary/app/api/follower-requests",
            file,
          ),
        ),
      ).toBe(true);
      expect(
        existsSync(
          nodePath.join(root, "apps/donor/app/api/follower-requests", file),
        ),
      ).toBe(false);
    },
  );

  it("exempts no route from the check (D-18, AL-2677 WP4b PR 9: D-07 retires the donor GraphQL endpoint, the last route left until WP2c, so every route of every app is read)", () => {
    expect(
      existsSync(nodePath.join(root, "apps/donor/app/api/graphql/route.ts")),
    ).toBe(false);
  });

  it("pins the cross-surface signed-in media mounts in donor and missionary to web_studio.edit with explicit staff context (AL-2679, plan 6.6 line 359, W6-R4)", () => {
    expect([...CROSS_SURFACE_MEDIA_ROUTES].sort()).toEqual([
      "apps/donor/app/api/media/[assetId]/route.ts",
      "apps/missionary/app/api/media/[assetId]/route.ts",
    ]);
    expect(
      existsSync(
        nodePath.join(root, "apps/admin/app/api/media/[assetId]/route.ts"),
      ),
    ).toBe(true);

    for (const route of CROSS_SURFACE_MEDIA_ROUTES) {
      expect(existsSync(nodePath.join(root, route))).toBe(true);
      const sources = handlerSources(route);
      const { capabilities, administrator } = requirements(sources);
      expect([...capabilities].sort()).toEqual(["web_studio.edit"]);
      expect(administrator).toBe(false);
      expect(
        sources.some((file) =>
          passesStaffOptionsToGetAuthContext(
            readFileSync(nodePath.join(root, file), "utf-8"),
          ),
        ),
      ).toBe(true);
    }
  });
});
