import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..", "..");

const bannedApiRouteImports = [
  "@asym/database/supabase/admin",
  "@asym/database/supabase/server",
  "@asym/database/supabase/client",
  "@supabase/ssr",
  "@supabase/supabase-js",
];

const bannedAppSourcePatterns = [
  "@asym/api/crm/client",
  "@asym/api/src/crm/client",
  "packages/api/src/crm/client",
  "TWENTY_API_KEY",
  "TWENTY_WEBHOOK_SECRET",
  "NEXT_PUBLIC_TWENTY_",
];

const bannedRawSupabaseAppImports = ["@supabase/supabase-js"];
const appRawSupabaseImportAllowlist = new Set([]);
const PRODUCT_SCAN_ROOTS = ["apps", "packages"];

export const BROWSER_CLIENT_LOADS = Object.freeze({
  followed: Object.freeze([
    "createBrowserClient named on any line",
    "the former client module, @asym/database/supabase or /client, named on any line in any quotes",
    "a value import of @supabase/* in a client module, over one line or several, comments before from included",
    "a side-effect import of @supabase/* in a client module",
    "a value re-export of @supabase/* from a client module",
    "a dynamic import() of @supabase/* in a client module",
    "a require() of @supabase/* in a client module",
  ]),
  notFollowed: Object.freeze([
    'a module without "use client" that a client module loads: no gate follows it. The import guard of pull request 3020 (tests/unit/packages/api/answer-modules-reach-no-node-module.test.ts) follows every runtime load only from modules named answer or answers, and refuses only Node built-ins and server-only, so once merged it does not cover a load of @supabase/* through such a module',
    'a comment just before the quoted name, as in from /* note */ "@supabase/ssr" or import(/* note */ "@supabase/ssr")',
    "a specifier built at run time from a variable, as in import(name)",
    "a file outside apps/** and packages/**",
    "a file under a skipped build or dependency directory: node_modules, .next, dist, coverage, .turbo and the deployment bundles of eve-runtime and admin",
  ]),
});

const CLIENT_DIRECTIVE =
  /^(?:\s|\/\/[^\n]*\n|\/\*[\s\S]*?\*\/)*["']use client["']/;

const BROWSER_CLIENT_LINE =
  /\bcreateBrowserClient\b|@asym\/database\/supabase(?:\/client|["'`])/;

const UP_TO_FROM = String.raw`(?:[^;/]|\/(?![/*])|\/\/[^\n]*\n|\/\*[\s\S]*?\*\/)*?\bfrom`;
const SUPABASE_SPECIFIER = String.raw`\s*["'\x60]@supabase\/`;

const CLIENT_MODULE_SUPABASE_LOADS = [
  String.raw`^[ \t]*import(?!\s+type\b)\s+${UP_TO_FROM}${SUPABASE_SPECIFIER}`,
  String.raw`^[ \t]*import${SUPABASE_SPECIFIER}`,
  String.raw`^[ \t]*export(?!\s+type\b)\s+${UP_TO_FROM}${SUPABASE_SPECIFIER}`,
  String.raw`\bimport\s*\(${SUPABASE_SPECIFIER}`,
  String.raw`\brequire\s*\(${SUPABASE_SPECIFIER}`,
].map((pattern) => new RegExp(pattern, "gm"));

const SOURCE_EXTENSIONS = new Set([
  ".ts",
  ".tsx",
  ".mts",
  ".cts",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
]);

const SKIP_DIRECTORY_NAMES = new Set([
  "node_modules",
  ".next",
  "dist",
  "coverage",
  ".turbo",
]);

const SKIP_REPO_RELATIVE_DIRECTORIES = new Set([
  "packages/eve-runtime/.eve",
  "packages/eve-runtime/.nitro",
  "packages/eve-runtime/.output",
  // withEve copies server/runtime dependencies into these deployment bundles.
  "apps/admin/.eve/vercel-services",
  "apps/admin/.vercel/output",
]);

const RETIRED_TWENTY_RUNTIME_MARKERS = [
  "TWENTY_API_URL",
  "TWENTY_API_KEY",
  "TWENTY_WEBHOOK_SECRET",
  "TWENTY_WORKSPACE_ID",
  "TWENTY_RATE_LIMIT_RPM",
  "CRM_SYNC_INBOUND_ENABLED",
  "CRM_SYNC_OUTBOUND_ENABLED",
  "CRM_SYNC_REPLAY_ENABLED",
  "CRM_SYNC_RECONCILIATION_ENABLED",
  "CRM_SYNC_WEBHOOK_TOLERANCE_SECONDS",
  "@asym/api/crm/client",
  "@asym/api/src/crm/client",
  "packages/api/src/crm/client",
  "NEXT_PUBLIC_TWENTY_",
];

const HISTORICAL_TWENTY_PATH_PREFIXES = ["docs/", "openspec/", "tests/"];
const RETIRED_TWENTY_SCAN_ROOTS = ["apps", "packages", "scripts"];
const RETIRED_TWENTY_SCANNER_PATH = "scripts/verify/data-boundary-check.mjs";

const IGNORED_GENERATED_RUNTIME_PREFIXES = [
  "packages/eve-runtime/.eve/",
  "packages/eve-runtime/.nitro/",
  "packages/eve-runtime/.output/",
  "apps/admin/.eve/vercel-services/",
  "apps/admin/.vercel/output/",
];

function toRepoRelative(filePath) {
  return path.relative(repoRoot, filePath).split(path.sep).join("/");
}

export function collectTypeScriptFiles(
  directoryPath,
  repositoryRoot = repoRoot,
) {
  const entries = readdirSync(directoryPath, { withFileTypes: true });
  const files = [];

  for (const entry of entries) {
    const entryPath = path.join(directoryPath, entry.name);

    if (entry.isDirectory()) {
      if (
        SKIP_DIRECTORY_NAMES.has(entry.name) ||
        SKIP_REPO_RELATIVE_DIRECTORIES.has(
          path.relative(repositoryRoot, entryPath).split(path.sep).join("/"),
        )
      ) {
        continue;
      }

      files.push(...collectTypeScriptFiles(entryPath, repositoryRoot));
      continue;
    }

    if (entry.isFile() && SOURCE_EXTENSIONS.has(path.extname(entry.name))) {
      files.push(entryPath);
    }
  }

  return files;
}

export function collectRetiredTwentyRuntimeViolationsFromSource(
  relativePath,
  source,
) {
  const normalized = relativePath.replaceAll("\\", "/");

  if (
    HISTORICAL_TWENTY_PATH_PREFIXES.some((prefix) =>
      normalized.startsWith(prefix),
    ) ||
    normalized === RETIRED_TWENTY_SCANNER_PATH ||
    IGNORED_GENERATED_RUNTIME_PREFIXES.some((prefix) =>
      normalized.startsWith(prefix),
    )
  ) {
    return [];
  }

  const isScannedRuntime =
    RETIRED_TWENTY_SCAN_ROOTS.some((root) =>
      normalized.startsWith(`${root}/`),
    ) || normalized === ".env.example";

  if (!isScannedRuntime) {
    return [];
  }

  return RETIRED_TWENTY_RUNTIME_MARKERS.flatMap((marker) =>
    source.includes(marker)
      ? [`${normalized}: retired Twenty runtime reference (${marker})`]
      : [],
  );
}

export function collectRetiredTwentyRuntimeViolations() {
  const files = RETIRED_TWENTY_SCAN_ROOTS.flatMap((dir) => {
    const directoryPath = path.join(repoRoot, dir);

    if (!statExists(directoryPath)) {
      return [];
    }

    return collectTypeScriptFiles(directoryPath);
  });

  const envExample = path.join(repoRoot, ".env.example");

  if (statExists(envExample)) {
    files.push(envExample);
  }

  return files.flatMap((filePath) =>
    collectRetiredTwentyRuntimeViolationsFromSource(
      toRepoRelative(filePath),
      readFileSync(filePath, "utf-8"),
    ),
  );
}

function collectApiRouteFiles() {
  const appsRoot = path.join(repoRoot, "apps");

  if (!statExists(appsRoot)) {
    return [];
  }

  const appDirectories = readdirSync(appsRoot, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => path.join(appsRoot, entry.name));

  const apiFiles = [];

  // App Router roots: `app/` (product apps) or `src/app/` (apps/factory-console).
  for (const appDirectory of appDirectories) {
    for (const routerRoot of [["app"], ["src", "app"]]) {
      const apiDirectory = path.join(appDirectory, ...routerRoot, "api");

      if (!statExists(apiDirectory)) {
        continue;
      }

      apiFiles.push(...collectTypeScriptFiles(apiDirectory));
    }
  }

  return apiFiles.filter(
    (filePath) => !toRepoRelative(filePath).endsWith("/api/health/route.ts"),
  );
}

function collectAppSourceFiles() {
  const appsRoot = path.join(repoRoot, "apps");

  if (!statExists(appsRoot)) {
    return [];
  }

  return collectTypeScriptFiles(appsRoot).filter(
    (filePath) =>
      !toRepoRelative(filePath).includes("/.next/") &&
      !toRepoRelative(filePath).includes("/node_modules/"),
  );
}

function collectProductSourceFiles() {
  return PRODUCT_SCAN_ROOTS.flatMap((dir) => {
    const directoryPath = path.join(repoRoot, dir);

    return statExists(directoryPath)
      ? collectTypeScriptFiles(directoryPath)
      : [];
  });
}

function statExists(targetPath) {
  try {
    return statSync(targetPath).isDirectory() || statSync(targetPath).isFile();
  } catch {
    return false;
  }
}

function collectViolations(filePath, bannedPatterns) {
  const relativePath = toRepoRelative(filePath);
  const lines = readFileSync(filePath, "utf-8").split(/\r?\n/);
  const violations = [];

  for (const [index, line] of lines.entries()) {
    const matchedImport = bannedPatterns.find((importPath) =>
      line.includes(importPath),
    );

    if (!matchedImport) {
      continue;
    }

    violations.push(`${relativePath}:${index + 1}:${line.trim()}`);
  }

  return violations;
}

export function collectAppSupabaseViolationsFromSource(relativePath, source) {
  if (appRawSupabaseImportAllowlist.has(relativePath)) {
    return [];
  }

  return source
    .split(/\r?\n/)
    .flatMap((line, index) =>
      bannedRawSupabaseAppImports.some((importPath) =>
        line.includes(importPath),
      )
        ? [`${relativePath}:${index + 1}:${line.trim()}`]
        : [],
    );
}

export function collectBrowserClientViolationsFromSource(relativePath, source) {
  const lines = source.split(/\r?\n/);

  const flagged = new Set(
    lines.flatMap((line, index) =>
      BROWSER_CLIENT_LINE.test(line) ? [index] : [],
    ),
  );

  if (CLIENT_DIRECTIVE.test(source)) {
    for (const pattern of CLIENT_MODULE_SUPABASE_LOADS) {
      for (const match of source.matchAll(pattern)) {
        flagged.add(source.slice(0, match.index).split("\n").length - 1);
      }
    }
  }

  return [...flagged]
    .sort((left, right) => left - right)
    .map((index) => `${relativePath}:${index + 1}:${lines[index].trim()}`);
}

function collectAppSupabaseViolations(filePath) {
  const relativePath = toRepoRelative(filePath);

  return collectAppSupabaseViolationsFromSource(
    relativePath,
    readFileSync(filePath, "utf-8"),
  );
}

function runDataBoundaryCheck() {
  const apiRouteFiles = collectApiRouteFiles();
  const appSourceFiles = collectAppSourceFiles();
  const productSourceFiles = collectProductSourceFiles();

  if (productSourceFiles.length === 0) {
    console.log(
      "No source files found under {apps,packages}/**/*.{ts,tsx,mts,cts,js,jsx,mjs,cjs}; data boundary check skipped.",
    );
    process.exit(0);
  }

  if (apiRouteFiles.length === 0) {
    console.log(
      "No app API route source files found under apps/*/{app,src/app}/api/**/*.{ts,tsx} (after exclusions); Supabase route boundary check skipped.",
    );
  }

  const apiRouteViolations = apiRouteFiles.flatMap((filePath) =>
    collectViolations(filePath, bannedApiRouteImports),
  );

  const appTwentyViolations = appSourceFiles.flatMap((filePath) =>
    collectViolations(filePath, bannedAppSourcePatterns),
  );

  const appSupabaseViolations = appSourceFiles.flatMap((filePath) =>
    collectAppSupabaseViolations(filePath),
  );

  const browserClientViolations = productSourceFiles.flatMap((filePath) =>
    collectBrowserClientViolationsFromSource(
      toRepoRelative(filePath),
      readFileSync(filePath, "utf-8"),
    ),
  );

  if (apiRouteViolations.length > 0) {
    console.error(
      "Data access boundary violations detected in apps/*/{app,src/app}/api/**/*.{ts,tsx}:",
    );
    console.error(apiRouteViolations.join("\n"));
    console.error("");
    console.error(
      "Route handlers under apps/*/{app,src/app}/api/ must be thin re-exports and must not import Supabase clients directly.",
    );
    console.error(
      "See docs/guides/architecture/data-access-boundary.md for the boundary rule and approved exceptions.",
    );
    process.exit(1);
  }

  if (appTwentyViolations.length > 0) {
    console.error(
      "Twenty CRM boundary violations detected in apps/**/*.{ts,tsx,mts,cts,js,jsx,mjs,cjs}:",
    );
    console.error(appTwentyViolations.join("\n"));
    console.error("");
    console.error(
      "App source must not import raw Twenty clients or reference server-only Twenty credentials.",
    );
    console.error(
      "Use stable @asym/api CRM contracts and thin route re-exports instead.",
    );
    process.exit(1);
  }

  if (appSupabaseViolations.length > 0) {
    console.error(
      "Raw Supabase client imports detected in apps/**/*.{ts,tsx,mts,cts,js,jsx,mjs,cjs}:",
    );
    console.error(appSupabaseViolations.join("\n"));
    console.error("");
    console.error(
      "App source must not import @supabase/supabase-js: server code uses @asym/database/supabase/server or /admin, and page code reaches data through its own app's API.",
    );
    process.exit(1);
  }

  if (browserClientViolations.length > 0) {
    console.error(
      "Browser database client violations detected in {apps,packages}/** product modules:",
    );
    console.error(browserClientViolations.join("\n"));
    console.error("");
    console.error(
      "No product module may make a browser database client. Page code reaches business data only through its own app's API: @asym/database/hooks and route-backed collections over ownApiFetch.",
    );
    console.error(
      "Storage is the one named exception: public objects and signed uploads on the project's own host, by path. See docs/guides/architecture/data-access-boundary.md.",
    );
    process.exit(1);
  }

  const retiredTwentyRuntimeViolations =
    collectRetiredTwentyRuntimeViolations();

  if (retiredTwentyRuntimeViolations.length > 0) {
    console.error("Retired Twenty CRM runtime violations detected:");
    console.error(retiredTwentyRuntimeViolations.join("\n"));
    console.error("");
    console.error(
      "Asym Postgres owns CRM truth. Remove live Twenty clients, credentials, routes, webhooks, and sync flags from current runtime source.",
    );
    process.exit(1);
  }

  console.log(
    "Data access boundary check passed: no direct Supabase imports in app API routes, no raw Twenty access, no raw Supabase client in app source, and no browser database client in any product module.",
  );
}

const isDirectExecution =
  process.argv[1] !== undefined &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectExecution) {
  runDataBoundaryCheck();
}
