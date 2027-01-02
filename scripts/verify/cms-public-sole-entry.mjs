#!/usr/bin/env node

import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import ts from "typescript";
import { invokedDirectly } from "../lib/invoked-directly.mjs";

const __dirname = import.meta.dirname;
const repoRoot = path.resolve(__dirname, "..", "..");

export const PUBLIC_CODE_PATH_PATTERNS = [
  /^apps\/admin\/app\/api\/cms\/public\//,
  /^apps\/admin\/src\/cms\/public\//,
  /^apps\/donor\/app\/\(public\)\//,
  /^apps\/donor\/lib\/cms\//,
];

export const PUBLIC_ROUTE_PATH_PATTERNS = [
  /^apps\/admin\/app\/api\/cms\/public\//,
  /^apps\/donor\/app\/\(public\)\//,
];

export const SOLE_ENTRY_ALLOWLIST = [];

const PAYLOAD_READ_METHODS = new Set([
  "find",
  "findByID",
  "findGlobal",
  "findVersions",
  "findVersionByID",
  "count",
]);

const ALIASED_READ_METHODS = new Set(["find", "findByID", "count"]);

const RULE_MESSAGES = {
  "visitor-input":
    "Use the published release for public content. Move visitor-dependent work to the private destination.",
  "payload-local-api-read":
    "Raw Payload Local API read in a public code path. Public content must go through the published-content reader (packages/api/src/cms/public).",
  "aliased-collection-read":
    "Aliased Payload collection read in a public code path. Public content must go through the published-content reader.",
  "override-access-true":
    "`overrideAccess: true` in a public code path skips the public-read access policy. Public reads run overrideAccess: false inside the published-content reader only.",
  "cms-http-call":
    "A public route calls the retired CMS over HTTP. Public pages read their live release through packages/api/src/cms/public.",
  "cms-schema-read":
    "A public route reads the cms schema. Public pages read their live release through packages/api/src/cms/public.",
};

const CMS_ADDRESS_MARKERS = ["CMS_BASE_URL", "/api/cms"];

const CODE_EXTENSIONS = [
  ".ts",
  ".tsx",
  ".mts",
  ".cts",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
];

export function normalizeRepoPath(filePath) {
  return filePath.replaceAll("\\", "/").replace(/^\.\//, "");
}

export function isPublicCodePath(relativePath) {
  const normalized = normalizeRepoPath(relativePath);

  return PUBLIC_CODE_PATH_PATTERNS.some((pattern) => pattern.test(normalized));
}

export function isPublicRoutePath(relativePath) {
  const normalized = normalizeRepoPath(relativePath);

  return PUBLIC_ROUTE_PATH_PATTERNS.some((pattern) => pattern.test(normalized));
}

export function isSoleEntryAllowlisted(relativePath) {
  return SOLE_ENTRY_ALLOWLIST.includes(normalizeRepoPath(relativePath));
}

export function propertyNameText(name) {
  if (ts.isComputedPropertyName(name)) {
    return ts.isStringLiteralLike(name.expression)
      ? name.expression.text
      : null;
  }

  return ts.isIdentifier(name) ||
    ts.isStringLiteralLike(name) ||
    ts.isNumericLiteral(name)
    ? name.text
    : null;
}

export function accessedProperty(expression) {
  if (ts.isPropertyAccessExpression(expression)) {
    return { receiver: expression.expression, name: expression.name.text };
  }

  if (
    ts.isElementAccessExpression(expression) &&
    expression.argumentExpression &&
    ts.isStringLiteralLike(expression.argumentExpression)
  ) {
    return {
      receiver: expression.expression,
      name: expression.argumentExpression.text,
    };
  }

  return null;
}

function expressionName(expression) {
  return ts.isIdentifier(expression)
    ? expression.text
    : accessedProperty(expression)?.name;
}

function objectMayHaveCollectionProperty(expression) {
  return expression.properties.some(
    (property) =>
      ts.isSpreadAssignment(property) ||
      ((ts.isPropertyAssignment(property) ||
        ts.isShorthandPropertyAssignment(property)) &&
        propertyNameText(property.name) === "collection"),
  );
}

function bindingChecker(source) {
  const options = {
    allowJs: true,
    noEmit: true,
    noLib: true,
    noResolve: true,
    types: [],
  };

  const host = {
    ...ts.createCompilerHost(options),
    getSourceFile: (name) => (name === source.fileName ? source : undefined),
  };

  return ts.createProgram([source.fileName], options, host).getTypeChecker();
}

export function bindingsOf(source) {
  let checker;

  return (node) => {
    if (!node || !ts.isIdentifier(node)) {
      return;
    }

    checker ??= bindingChecker(source);

    const symbol = ts.isShorthandPropertyAssignment(node.parent)
      ? checker.getShorthandAssignmentValueSymbol(node.parent)
      : checker.getSymbolAtLocation(node);

    return symbol?.declarations?.[0];
  };
}

function shouldFlagAliasedRead(call, declarationOf) {
  const firstArgument = call.arguments[0];

  if (!firstArgument) {
    return false;
  }

  if (ts.isObjectLiteralExpression(firstArgument)) {
    return objectMayHaveCollectionProperty(firstArgument);
  }

  const callback = declarationOf(firstArgument)?.initializer ?? firstArgument;

  return !ts.isArrowFunction(callback) && !ts.isFunctionExpression(callback);
}

function createViolationCollector(normalized, sourceFile) {
  const violations = [];
  const seen = new Set();

  function addViolation(node, id) {
    const line =
      sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line +
      1;

    const key = `${id}:${line}`;

    if (seen.has(key)) {
      return;
    }

    seen.add(key);

    const detail =
      id === "visitor-input" ? `${node.getText(sourceFile)}. ` : "";

    violations.push(
      `${normalized}:${line}: ${detail}${RULE_MESSAGES[id]} [${id}]`,
    );
  }

  return { violations, addViolation };
}

function collectRawReadViolations(normalized, sourceFile, declarationOf) {
  const { violations, addViolation } = createViolationCollector(
    normalized,
    sourceFile,
  );

  function visit(node) {
    if (ts.isCallExpression(node)) {
      const property = accessedProperty(node.expression);

      if (property && PAYLOAD_READ_METHODS.has(property.name)) {
        if (expressionName(property.receiver) === "payload") {
          addViolation(node, "payload-local-api-read");
        } else if (
          ALIASED_READ_METHODS.has(property.name) &&
          shouldFlagAliasedRead(node, declarationOf)
        ) {
          addViolation(node, "aliased-collection-read");
        }
      }
    }

    const property = accessedProperty(node);

    if (
      property?.name === "db" &&
      expressionName(property.receiver) === "payload"
    ) {
      addViolation(node, "payload-local-api-read");
    }

    if (
      ts.isPropertyAssignment(node) &&
      propertyNameText(node.name) === "overrideAccess" &&
      node.initializer.kind === ts.SyntaxKind.TrueKeyword
    ) {
      addViolation(node, "override-access-true");
    }

    ts.forEachChild(node, visit);
  }

  visit(sourceFile);

  return violations;
}

function mentionsCmsAddress(node) {
  if (
    (ts.isIdentifier(node) && node.text === "CMS_BASE_URL") ||
    ((ts.isStringLiteralLike(node) ||
      ts.isTemplateHead(node) ||
      ts.isTemplateMiddle(node) ||
      ts.isTemplateTail(node)) &&
      CMS_ADDRESS_MARKERS.some((marker) => node.text.includes(marker)))
  ) {
    return true;
  }

  return ts.forEachChild(node, mentionsCmsAddress) ?? false;
}

function isRuntimeEnvMapping(node) {
  const parent = node.parent;

  return (
    parent !== undefined &&
    ts.isPropertyAssignment(parent) &&
    parent.initializer === node &&
    propertyNameText(parent.name) === "CMS_BASE_URL"
  );
}

function isFetchCall(node) {
  return (
    ts.isCallExpression(node) && expressionName(node.expression) === "fetch"
  );
}

function isCmsSchemaCall(node) {
  const key = ts.isCallExpression(node) && node.arguments[0];

  return (
    key &&
    ts.isStringLiteralLike(key) &&
    key.text === "cms" &&
    accessedProperty(node.expression)?.name === "schema"
  );
}

function collectRouteReadViolations(normalized, sourceFile) {
  const { violations, addViolation } = createViolationCollector(
    normalized,
    sourceFile,
  );

  function visit(node) {
    if (isFetchCall(node) && node.arguments.some(mentionsCmsAddress)) {
      addViolation(node, "cms-http-call");
    }

    if (
      accessedProperty(node)?.name === "CMS_BASE_URL" &&
      !isRuntimeEnvMapping(node)
    ) {
      addViolation(node, "cms-http-call");
    }

    if (isCmsSchemaCall(node)) {
      addViolation(node, "cms-schema-read");
    }

    ts.forEachChild(node, visit);
  }

  visit(sourceFile);

  return violations;
}

const PUBLIC_RENDERERS = [
  /^apps\/admin\/src\/cms\/publish-serializer\.ts$/,
  /^apps\/donor\/app\/layout\.tsx$/,
  /^apps\/donor\/app\/\(public\)\/(?!\(solid\)\/checkout\/)/,
  /^packages\/api\/src\/cms\/public\//,
  /^packages\/lib\/cms\/(?:public-|release-)/,
  /^packages\/ui\/components\/public\//,
];

function isPublicRenderer(file) {
  return PUBLIC_RENDERERS.some((pattern) =>
    pattern.test(normalizeRepoPath(file)),
  );
}

const shell = "apps/donor/app/layout.tsx";
const website = "apps/donor/app/(public)";
const slug = `${website}/(solid)/[[...cmsSlug]]`;
const page = `${slug}/page.tsx`;
const chrome = `${website}/site-chrome.tsx`;
const guest = "packages/api/src/donate/guest/config-handler.ts";
const metadata = "apps/donor/lib/core-metadata.ts";
const portal = `${website}/website-portal-link.tsx`;
const links = "packages/api/src/cms/public/website-links.ts";
const commonFields = ["NAME_GENERATION_HEADER", "SITE_ID_HEADER"];

const PUBLIC_EDGES = new Map([
  [
    "@asym/auth/core-names",
    {
      follow: true,
      reason: "Keep the public website and Core on their respective hosts.",
      callers: {
        [links]: ["coreHostText", "isCoreDevelopmentHost", "isCoreName"],
        [metadata]: ["isCoreName"],
        [portal]: ["isCoreName"],
        [chrome]: ["isCoreName"],
      },
    },
  ],
  [
    "@asym/auth/donor-account-zone",
    {
      follow: true,
      reason: "Keep account addresses separate from published website hosts.",
      callers: { [chrome]: ["donorAccountAddress"] },
    },
  ],
  [
    "@asym/auth/donor-account-name",
    {
      follow: true,
      reason: "Match an account host to its organization by anonymous lookup.",
      callers: { "apps/donor/lib/address-name.ts": ["lookUpDonorAccountName"] },
    },
  ],
  [
    "@asym/auth/release-admission",
    {
      follow: true,
      reason: "Check the release and bound the time spent reading it.",
      callers: {
        [page]: ["isPublicReleaseAdmissionOn"],
        [chrome]: ["isPublicReleaseAdmissionOn", "verifySiteChromeProof"],
        [links]: ["isPublicReleaseAdmissionOn", "withinPublicReadDeadline"],
        [guest]: ["withinPublicReadDeadline"],
        "packages/api/src/donate/guest/giving-accepted.ts": [
          "withinPublicReadDeadline",
        ],
        "packages/api/src/cms/public/old-address.ts": [
          "withinPublicReadDeadline",
        ],
        "packages/api/src/cms/public/site.ts": ["withinPublicReadDeadline"],
        "packages/api/src/cms/public/trail.ts": ["withinPublicReadDeadline"],
        "packages/api/src/cms/public/frames.ts": ["withinPublicReadDeadline"],
        "packages/api/src/cms/public/release.ts": [
          "admitPublicRequest",
          "withinPublicReadDeadline",
        ],
      },
    },
  ],
  [
    "@asym/auth/policy-pages",
    {
      follow: true,
      reason: "The root distinguishes policy pages from other destinations.",
      callers: { [shell]: ["POLICY_PAGE_PATHS"] },
    },
  ],
  [
    "next/headers",
    {
      reason:
        "Only the host and verified release fields select the page and its links.",
      callers: {
        [page]: ["headers"],
        [chrome]: ["headers"],
        [portal]: ["headers"],
        [metadata]: ["headers"],
      },
    },
  ],
  [
    "@asym/auth/request-headers",
    {
      reason: "The proxy selects the live release and signs the menu.",
      callers: {
        [page]: [...commonFields, "RELEASE_ID_HEADER"],
        [chrome]: [
          ...commonFields,
          "ACCOUNT_TENANT_HEADER",
          "PATHNAME_HEADER",
          "SITE_CHROME_STAMP_HEADER",
        ],
      },
    },
  ],
  [
    "@asym/auth/tenant-navigation",
    {
      reason: "Links respect document crossings and the application base path.",
      callers: {
        [shell]: ["DocumentPolicyBoundary"],
        [`${slug}/missionaries-link.tsx`]: ["TenantLink", "useTenantHref"],
        [`${slug}/release-frames.tsx`]: ["TenantLink"],
        [`${slug}/release-surface.tsx`]: ["TenantLink", "TenantFragmentLink"],
        [`${slug}/support-our-ministry.tsx`]: ["TenantLink"],
        "packages/ui/components/public/footer.tsx": ["TenantLink"],
        "packages/ui/components/public/navbar-client.tsx": [
          "isPlainClick",
          "TenantFragmentLink",
          "TenantLink",
          "useRoutePathname",
        ],
        "packages/ui/components/view-transitions/route-main-boundary.tsx": [
          "useRoutePathname",
        ],
      },
    },
  ],
  [
    "@asym/database/providers",
    {
      reason: "The root clears cached queries on document changes.",
      callers: { [shell]: ["QueryProvider"] },
    },
  ],
  [
    "@asym/auth/portal-document",
    {
      reason: "The root separates the two document trees.",
      callers: { [shell]: ["PortalSegmentBoundary"] },
    },
  ],
  [
    "@asym/ui/components/scope-reload-notices",
    {
      reason: "The shared shell handles document changes.",
      callers: { [shell]: ["ScopeReloadNotices"] },
    },
  ],
  [
    "@asym/auth/organization-name",
    {
      reason:
        "Exclude private return paths and classify the guest giving host.",
      callers: {
        [links]: ["isSessionRootPath"],
        [guest]: ["isOrganizationNameRequest"],
      },
    },
  ],
  [
    "@asym/auth/front",
    {
      reason: "Path checks keep dashboard addresses reserved.",
      callers: {
        "apps/donor/lib/route-policy.ts": ["matchesDashboardPrefix"],
      },
    },
  ],
  [
    "@asym/auth/route-path",
    {
      reason: "Path parsing is pure and reads no visitor state.",
      callers: {
        "apps/donor/lib/route-policy.ts": [
          "NEXT_ROOT_TRANSPORT_PATH",
          "NEXT_RSC_SEGMENT_STRIPPED_SUFFIX",
          "NEXT_RSC_SEGMENT_SUFFIX",
          "NEXT_RSC_SEGMENTS_DIR_SUFFIX",
          "NEXT_RSC_SUFFIX",
          "resolveRoutePath",
        ],
      },
    },
  ],
  [
    "packages/api/src/admin/sites/contract.ts",
    {
      reason: "The public menu uses the Site name length limit.",
      callers: {
        "packages/api/src/cms/public/site.ts": ["NAME_MAX_CODE_POINTS"],
      },
    },
  ],
  [
    "packages/api/src/donate/guest/intake-handler.ts",
    {
      reason: "Guest giving shares a refusal response with checkout.",
      callers: { [guest]: ["noDonorAccount"] },
    },
  ],
]);

const VISITOR_MODULE =
  /(?:^|[/_.-])(?:auth|cookies?|sessions?|users?|roles?|permissions?|capabilities|(?<!url-)segments?|geo(?:graphy|location)?|experiments?|personalization|targeting)(?:$|[/_.-])|supabase\/(?:server|admin)|@supabase\/ssr|@vercel\/functions|^flags(?:\/|$)/i;

const VISITOR_BINDING =
  /cookies?|session|useSearchParams|(?:get|read|current|use|require|has|check|can)(?:actor|user|auth|role|permission|segment|geo|experiment)|capabilit|geolocation|personaliz|experiment|authorization/i;

const VISITOR_HEADER =
  /^(?:cookie|authorization|referer|user-agent|accept-language|forwarded|x-forwarded-for|x-real-ip|x-vercel-ip-.+|cf-ipcountry|x-country(?:-code)?|cloudfront-viewer-country(?:-.+)?|x-experiment.*|x-asym-.+|sec-ch-.+)$/i;

function visitorDependency(specifier, names) {
  return (
    VISITOR_MODULE.test(specifier.replace(/cookie-policy$/, "")) ||
    names.some(
      (name) => !name.startsWith("CookiePolicy") && VISITOR_BINDING.test(name),
    )
  );
}

function headerRead(node) {
  const property = ts.isCallExpression(node)
    ? accessedProperty(node.expression)
    : null;

  return property?.name === "get" || property?.name === "has"
    ? { receiver: property.receiver, key: node.arguments[0] }
    : null;
}

function readsVisitorHeader(node) {
  const key = headerRead(node)?.key;

  return key && ts.isStringLiteralLike(key) && VISITOR_HEADER.test(key.text);
}

function isWrapper(node) {
  return (
    ts.isAwaitExpression(node) ||
    ts.isParenthesizedExpression(node) ||
    ts.isAsExpression(node) ||
    ts.isSatisfiesExpression(node)
  );
}

function unwrapped(node) {
  return node && isWrapper(node) ? unwrapped(node.expression) : node;
}

function wrapped(node) {
  return isWrapper(node.parent) ? wrapped(node.parent) : node;
}

function isReference(node) {
  return (
    ts.isIdentifier(node) &&
    node.parent.propertyName !== node &&
    (node.parent.name !== node || ts.isShorthandPropertyAssignment(node.parent))
  );
}

export function isConstant(node) {
  return (
    node &&
    ts.isVariableDeclaration(node) &&
    ts.isIdentifier(node.name) &&
    (node.parent.flags & ts.NodeFlags.Const) !== 0
  );
}

function constantValue(node, declarationOf) {
  const declaration = declarationOf(unwrapped(node));

  return isConstant(declaration)
    ? unwrapped(declaration.initializer)
    : undefined;
}

function destructuredValue(node, declarationOf) {
  const declaration = declarationOf(node);

  return declaration &&
    ts.isBindingElement(declaration) &&
    ts.isVariableDeclaration(ts.walkUpBindingElementsAndPatterns(declaration))
    ? declaration
    : undefined;
}

function importedName(node, declarationOf) {
  const declaration = declarationOf(node);

  if (!declaration || !ts.isImportSpecifier(declaration)) {
    return null;
  }

  return {
    name: (declaration.propertyName ?? declaration.name).text,
    from: declaration.parent.parent.parent.moduleSpecifier.text,
  };
}

const REQUEST_HEADERS = "@asym/auth/request-headers";

function requestHeaderMisuse(file, source, declarationOf) {
  const readers = new Set(
    source.statements
      .filter(
        (node) =>
          ts.isImportDeclaration(node) &&
          node.moduleSpecifier.text === "next/headers",
      )
      .flatMap((node) => node.importClause?.namedBindings?.elements ?? []),
  );

  if (!readers.size) {
    return () => false;
  }

  const callsReader = (node) =>
    node &&
    ts.isCallExpression(node) &&
    readers.has(declarationOf(node.expression));

  const fields = PUBLIC_EDGES.get(REQUEST_HEADERS).callers[file];

  function readsListedField(value) {
    if (
      ts.isCallExpression(value.parent) &&
      importedName(value.parent.expression, declarationOf)?.name ===
        "publicRequestHost"
    ) {
      return true;
    }

    const read = value.parent.parent && headerRead(value.parent.parent);

    if (read?.receiver !== value || !read.key) {
      return false;
    }

    if (ts.isStringLiteralLike(read.key)) {
      return read.key.text.toLowerCase() === "host";
    }

    const field = importedName(read.key, declarationOf);

    return (
      field?.from === REQUEST_HEADERS && Boolean(fields?.includes(field.name))
    );
  }

  return (node) => {
    if (callsReader(node)) {
      const value = wrapped(node);

      return !readsListedField(value) && !isConstant(value.parent);
    }

    if (!isReference(node)) {
      return false;
    }

    return readers.has(declarationOf(node))
      ? !callsReader(node.parent)
      : callsReader(constantValue(node, declarationOf)) &&
          !readsListedField(wrapped(node));
  };
}

function readProperty(node) {
  if (ts.isBindingElement(node) && ts.isObjectBindingPattern(node.parent)) {
    const holder = node.parent.parent;

    return {
      name: propertyNameText(node.propertyName ?? node.name),
      receiver: ts.isVariableDeclaration(holder) ? holder.initializer : null,
    };
  }

  if (ts.isPropertyAssignment(node) || ts.isShorthandPropertyAssignment(node)) {
    const assignment = node.parent.parent;

    if (ts.isBinaryExpression(assignment) && assignment.left === node.parent) {
      return { name: propertyNameText(node.name), receiver: assignment.right };
    }
  }

  return accessedProperty(node);
}

function isCoreApiAddress(file, node) {
  if (
    !(ts.isStringLiteralLike(node) || ts.isTemplateHead(node)) ||
    !/^\/api\/(?!cms(?:\/|$)|media\/)/.test(node.text)
  ) {
    return false;
  }

  const parent = ts.isTemplateHead(node) ? node.parent.parent : node.parent;

  if (
    node.text === "/api/" &&
    ts.isCallExpression(parent) &&
    accessedProperty(parent.expression)?.name === "startsWith"
  ) {
    return false;
  }

  return (
    isPublicRenderer(file) ||
    isFetchCall(parent) ||
    node.text.startsWith("/api/auth/session")
  );
}

const VISITOR_PROPERTIES = new Set([
  "cookie",
  "cookies",
  "geolocation",
  "getSession",
  "getUser",
  "localStorage",
  "referrer",
  "sessionStorage",
  "userAgent",
  "useSearchParams",
]);

const VISITOR_GLOBALS = new Set(["localStorage", "sessionStorage"]);

const DOCUMENT_ADDRESSES = new Set(["URL", "baseURI", "documentURI"]);

function readsBrowserAddress(node, declarationOf, seen = new Set()) {
  if (!node || seen.has(node)) {
    return false;
  }

  seen.add(node);
  const property = readProperty(node);

  if (
    property?.name === "location" ||
    (DOCUMENT_ADDRESSES.has(property?.name) &&
      property.receiver &&
      expressionName(property.receiver) === "document")
  ) {
    return true;
  }

  if (ts.isBindingElement(node)) {
    const holder = node.parent.parent;

    return [
      node.initializer,
      ts.isBindingElement(holder) ? holder : holder.initializer,
    ].some((value) => readsBrowserAddress(value, declarationOf, seen));
  }

  if (isReference(node)) {
    const value =
      destructuredValue(node, declarationOf) ??
      constantValue(node, declarationOf);

    return value
      ? readsBrowserAddress(value, declarationOf, seen)
      : node.text === "location" && !declarationOf(node);
  }

  return Boolean(
    ts.forEachChild(node, (child) =>
      readsBrowserAddress(child, declarationOf, seen),
    ),
  );
}

function readsVisitorProperty(file, source, node, declarationOf) {
  const property = readProperty(node);

  if (!property) {
    return isReference(node) && VISITOR_GLOBALS.has(node.text);
  }

  const receiver = property.receiver?.getText(source) ?? "";

  if (property.name === "searchParams") {
    if (
      !isPublicRenderer(file) &&
      declarationOf(property.receiver)?.type?.getText(source) === "URL"
    ) {
      return false;
    }

    const address =
      constantValue(property.receiver, declarationOf) ??
      unwrapped(property.receiver);

    return !(
      address &&
      ts.isNewExpression(address) &&
      address.expression.getText(source) === "URL" &&
      !readsBrowserAddress(address, declarationOf)
    );
  }

  if (
    property.name === "cookie" &&
    receiver === "openPolicyConfig" &&
    file === `${website}/(solid)/cookies/page.tsx`
  ) {
    return false;
  }

  const visitor =
    VISITOR_PROPERTIES.has(property.name) ||
    (["language", "languages"].includes(property.name) &&
      /(?:^|\.)navigator$/.test(receiver)) ||
    (property.name === "search" &&
      (/(?:^|\.)location$/.test(receiver) ||
        readsBrowserAddress(property.receiver, declarationOf)));

  const value = visitor && constantValue(property.receiver, declarationOf);

  return visitor && !(value && ts.isObjectLiteralExpression(value));
}

function resolveCodeFile(unresolvedPath, sourceRoot, availableFiles) {
  const normalized = path.posix.normalize(unresolvedPath);

  if (
    !normalized.startsWith(`${sourceRoot}/`) &&
    !/^(?:apps|packages)\//.test(normalized)
  ) {
    return null;
  }

  const candidates = [normalized];
  const extension = path.posix.extname(normalized);

  if (CODE_EXTENSIONS.includes(extension)) {
    const withoutExtension = normalized.slice(0, -extension.length);

    for (const codeExtension of CODE_EXTENSIONS) {
      candidates.push(`${withoutExtension}${codeExtension}`);
    }
  } else {
    for (const codeExtension of CODE_EXTENSIONS) {
      candidates.push(
        `${normalized}${codeExtension}`,
        `${normalized}/index${codeExtension}`,
      );
    }
  }

  return candidates.find((candidate) => availableFiles.has(candidate)) ?? null;
}

function resolveWorkspaceImport(specifier, availableFiles) {
  try {
    const resolvedUrl = import.meta.resolve(specifier);

    const resolvedPath = normalizeRepoPath(
      path.relative(repoRoot, fileURLToPath(resolvedUrl)),
    );

    if (!resolvedPath.startsWith("packages/")) {
      return null;
    }

    return availableFiles.has(resolvedPath) ? resolvedPath : null;
  } catch {
    return null;
  }
}

export function resolveReachableImport(importer, specifier, availableFiles) {
  if (specifier.startsWith("@asym/")) {
    const [, workspace, ...rest] = specifier.split("/");
    const root = `packages/${workspace}`;

    return (
      resolveWorkspaceImport(specifier, availableFiles) ??
      resolveCodeFile([root, ...rest].join("/"), root, availableFiles) ??
      resolveCodeFile([root, "src", ...rest].join("/"), root, availableFiles)
    );
  }

  const sourceRoot = /^(apps\/(?:admin|donor)|packages\/[^/]+)\//.exec(
    importer,
  )?.[1];

  if (!sourceRoot) {
    return null;
  }

  let unresolvedPath;

  if (specifier.startsWith("./") || specifier.startsWith("../")) {
    unresolvedPath = path.posix.join(path.posix.dirname(importer), specifier);
  } else if (
    specifier.startsWith("@/") &&
    (sourceRoot.startsWith("apps/") || sourceRoot === "packages/ui")
  ) {
    unresolvedPath = path.posix.join(sourceRoot, specifier.slice(2));
  } else {
    return null;
  }

  return resolveCodeFile(unresolvedPath, sourceRoot, availableFiles);
}

function inspectImports(file, source, sources, declarationOf) {
  const { violations, addViolation } = createViolationCollector(file, source);
  const imports = [];
  const rendering = [];

  const misusesHeaders = requestHeaderMisuse(file, source, declarationOf);

  function check(node, specifier, names = []) {
    if (!specifier || !ts.isStringLiteralLike(specifier)) {
      addViolation(node, "visitor-input");

      return;
    }

    const target = resolveReachableImport(file, specifier.text, sources);
    const edge = PUBLIC_EDGES.get(specifier.text) ?? PUBLIC_EDGES.get(target);

    if (target) {
      imports.push(target);

      if (!edge || edge.follow) {
        rendering.push(target);
      }
    }

    const allowed = edge?.callers[file];

    if (
      edge
        ? !names.length || names.some((name) => !allowed?.includes(name))
        : visitorDependency(specifier.text, names)
    ) {
      addViolation(node, "visitor-input");
    }
  }

  function visit(node) {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      const clause = ts.isImportDeclaration(node) ? node.importClause : node;

      const bindings = ts.isImportDeclaration(node)
        ? clause?.namedBindings
        : node.exportClause;

      if (node.moduleSpecifier && !clause?.isTypeOnly) {
        const names =
          bindings && "elements" in bindings
            ? bindings.elements
                .filter((item) => !item.isTypeOnly)
                .map((item) => (item.propertyName ?? item.name).text)
            : [];

        if (ts.isImportDeclaration(node) && clause?.name) {
          names.push("default", clause.name.text);
        }

        if (names.length || !bindings?.elements?.length) {
          check(node, node.moduleSpecifier, names);
        }
      }
    }

    if (
      ts.isImportEqualsDeclaration(node) &&
      !node.isTypeOnly &&
      ts.isExternalModuleReference(node.moduleReference)
    ) {
      check(node, node.moduleReference.expression);
    }

    if (
      misusesHeaders(node) ||
      readsVisitorHeader(node) ||
      readsVisitorProperty(file, source, node, declarationOf) ||
      isCoreApiAddress(file, node) ||
      (ts.isCallExpression(node) &&
        ts.isIdentifier(node.expression) &&
        node.expression.text === "useSearchParams")
    ) {
      addViolation(node, "visitor-input");
    }

    if (
      ts.isCallExpression(node) &&
      (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(node.expression) &&
          node.expression.text === "require"))
    ) {
      check(node, node.arguments[0]);
    }

    ts.forEachChild(node, visit);
  }

  visit(source);

  return { imports, rendering, visitor: violations };
}

function inspectSource(file, source, sources) {
  const target = ts.ScriptTarget.Latest;
  const parsed = ts.createSourceFile(file, source, target, true);

  const declarationOf = bindingsOf(parsed);

  return {
    ...inspectImports(file, parsed, sources, declarationOf),
    raw: isSoleEntryAllowlisted(file)
      ? []
      : collectRawReadViolations(file, parsed, declarationOf),
    route: collectRouteReadViolations(file, parsed),
  };
}

/**
 * Pure per-file checker (unit-tested): returns one violation string per
 * offending line, empty when the file is clean, allowlisted, or outside the
 * public code paths.
 */
export function collectCmsPublicSoleEntryViolationsFromSource(
  relativePath,
  source,
) {
  const normalized = normalizeRepoPath(relativePath);

  if (
    (!isPublicCodePath(normalized) && !isPublicRenderer(normalized)) ||
    isSoleEntryAllowlisted(normalized)
  ) {
    return [];
  }

  const result = inspectSource(normalized, source, new Map());

  return [
    ...(isPublicCodePath(normalized) ? result.raw : []),
    ...(isPublicRenderer(normalized) ? result.visitor : []),
  ];
}

export function collectCmsPublicSoleEntryViolationsFromSources(
  entryFiles,
  sources,
) {
  const normalizedSources = new Map(
    [...sources].map(([file, source]) => [normalizeRepoPath(file), source]),
  );

  const modules = new Map();

  function scan(file) {
    if (!modules.has(file) && normalizedSources.has(file)) {
      const text = normalizedSources.get(file);
      modules.set(file, inspectSource(file, text, normalizedSources));
    }

    return modules.get(file);
  }

  function walk(entries, rule) {
    const queue = new Map(
      entries.map(normalizeRepoPath).map((file) => [file, file]),
    );

    const violations = [];

    for (const [file, chain] of queue) {
      const result = scan(file);

      if (result) {
        for (const target of rule === "visitor"
          ? result.rendering
          : result.imports) {
          if (!queue.has(target)) {
            queue.set(target, `${chain} -> ${target}`);
          }
        }

        violations.push(
          ...result[rule].map((message) => `${message} (${chain})`),
        );
      }
    }

    return violations;
  }

  return [
    ...walk(entryFiles.filter(isPublicCodePath), "raw"),
    ...walk(entryFiles.filter(isPublicRenderer), "visitor"),
    ...walk(entryFiles.filter(isPublicRoutePath), "route"),
  ];
}

export function listReachableSourceFiles() {
  const result = spawnSync(
    "git",
    ["ls-files", "--", "apps/admin", "apps/donor", "packages"],
    { cwd: repoRoot, encoding: "utf-8", stdio: "pipe" },
  );

  if (result.status !== 0) {
    console.error(result.stderr || "error: git ls-files failed");
    process.exit(result.status ?? 1);
  }

  return result.stdout
    .split(/\r?\n/)
    .filter(Boolean)
    .filter((file) => CODE_EXTENSIONS.includes(path.posix.extname(file)));
}

function main() {
  const files = listReachableSourceFiles();

  const sources = new Map(
    files.map((file) => [
      file,
      readFileSync(path.join(repoRoot, file), "utf-8"),
    ]),
  );

  const publicEntryFiles = files.filter(
    (file) => isPublicCodePath(file) || isPublicRenderer(file),
  );

  const violations = collectCmsPublicSoleEntryViolationsFromSources(
    publicEntryFiles,
    sources,
  );

  if (violations.length > 0) {
    console.error(
      "Public content must use the published reader and be the same for every visitor.",
    );
    console.error(violations.join("\n"));
    process.exit(1);
  }

  console.log(
    `CMS public sole-entry check passed: ${publicEntryFiles.length} public-path files and their app/workspace imports, no raw Payload reads outside the choke-point, and no public route calls the CMS over HTTP or reads the cms schema.`,
  );
}

if (invokedDirectly(import.meta.url)) {
  main();
}
