import path from "node:path";

export const AUTH_LINKS = "packages/api/src/auth/auth-links.ts";
export const ADDRESS_CHANGE = "packages/api/src/auth/address-change.ts";
export const PRODUCERS = "packages/api/src/auth/doorway-producers.ts";
export const DOORWAY = "packages/api/src/auth/doorway.ts";
export const LINK_ROUTES = [
  "apps/admin/app/auth/link/[selector]/route.ts",
  "apps/donor/app/auth/link/[selector]/route.ts",
  "apps/missionary/app/auth/link/[selector]/route.ts",
];

export const GATE_LIMIT =
  "This gate reads each source file's syntax tree. It cannot see a name built from strings while the program runs (a property, an export, a module path or a provider path joined at run time), so a reviewer must look for one.";

export interface PackageInfo {
  name: string;
  dir: string;
  exports: unknown;
}

export interface Sources {
  files: ReadonlyMap<string, string>;
  packages: readonly PackageInfo[];
}

function argumentsAt(text: string, open: number): string {
  let depth = 0;
  for (let at = open; at < text.length; at += 1) {
    if (text[at] === "(") depth += 1;
    if (text[at] === ")") depth -= 1;
    if (depth === 0) return text.slice(open + 1, at);
  }
  return text.slice(open + 1);
}

const SETS_EMAIL = /(^|[{,\s])email\s*(:|,|\})/;

function addressWrites(file: string, text: string): string[] {
  const found: string[] = [];
  const product = /^(apps|packages)\//.test(file);
  for (const match of text.matchAll(/(?<!\/api)\/admin\/users\//g)) {
    const end = text.indexOf(");", match.index);
    const call = text.slice(match.index, end < 0 ? undefined : end);
    if (product || SETS_EMAIL.test(call))
      found.push(`${file}: the provider's user endpoint at ${match.index}`);
  }
  for (const match of text.matchAll(/\b(updateUserById|updateUser)\s*\(/g)) {
    const args = argumentsAt(text, match.index + match[0].length - 1);
    if (SETS_EMAIL.test(args))
      found.push(`${file}: ${match[1]} with an address at ${match.index}`);
  }
  for (const match of text.matchAll(
    /update\s+auth\.users\b[^;]*?\bset\b[^;]*?\bemail\s*=/gi,
  ))
    found.push(`${file}: an address written to auth.users at ${match.index}`);
  return found;
}

function importers(files: ReadonlyMap<string, string>, target: string) {
  const base = target.replace(/\.tsx?$/, "");
  return [...files]
    .filter(([file, text]) => {
      if (file === target) return false;
      for (const [, spec] of text.matchAll(/from\s+"([^"]+)"/g)) {
        if (!spec!.startsWith(".")) continue;
        const resolved = path.posix.normalize(
          path.posix.join(path.posix.dirname(file), spec!),
        );
        if (resolved === base) return true;
      }
      return false;
    })
    .map(([file]) => file);
}

function functionBody(text: string, name: string): string {
  const start = text.indexOf(`function ${name}(`);
  if (start < 0) return "";
  const open = text.indexOf("{", text.indexOf(")", start));
  let depth = 0;
  for (let at = open; at < text.length; at += 1) {
    if (text[at] === "{") depth += 1;
    if (text[at] === "}") depth -= 1;
    if (depth === 0) return text.slice(open, at + 1);
  }
  return "";
}

const same = (left: readonly string[], right: readonly string[]) =>
  JSON.stringify([...left].sort()) === JSON.stringify([...right].sort());

export function loginAddressViolations({ files, packages }: Sources): string[] {
  const violations: string[] = [];
  const read = (file: string) => files.get(file) ?? "";
  const sites = [...files].flatMap(([file, text]) => addressWrites(file, text));
  const allowed = sites.filter((site) =>
    site.startsWith(`${AUTH_LINKS}: the provider's user endpoint`),
  );
  if (allowed.length !== 1)
    violations.push(
      `${AUTH_LINKS}: setLoginAddress is not the one address write`,
    );
  violations.push(...sites.filter((site) => !allowed.includes(site)));
  const body = functionBody(read(AUTH_LINKS), "setLoginAddress");
  if (!/\/admin\/users\//.test(body) || !/\bemail\b/.test(body))
    violations.push(`${AUTH_LINKS}: setLoginAddress does not set the address`);

  const callers = [...files]
    .filter(
      ([file, text]) => file !== AUTH_LINKS && text.includes("setLoginAddress"),
    )
    .map(([file]) => file);
  if (!same(callers, [ADDRESS_CHANGE]))
    violations.push(`setLoginAddress is named in ${callers.join(", ")}`);
  const text = read(ADDRESS_CHANGE);
  if ((text.match(/setLoginAddress\(/g) ?? []).length !== 1)
    violations.push(`${ADDRESS_CHANGE}: setLoginAddress is not called once`);
  if (
    !functionBody(text, "applyLoginAddressChange").includes("setLoginAddress(")
  )
    violations.push(`${ADDRESS_CHANGE}: the call is outside the one function`);
  if (/export\s+(async\s+)?function\s+applyLoginAddressChange/.test(text))
    violations.push(`${ADDRESS_CHANGE}: applyLoginAddressChange is exported`);
  if ((text.match(/applyLoginAddressChange\(/g) ?? []).length !== 2)
    violations.push(
      `${ADDRESS_CHANGE}: applyLoginAddressChange is reached twice`,
    );

  const toChange = importers(files, ADDRESS_CHANGE);
  if (!same(toChange, [PRODUCERS]))
    violations.push(`${ADDRESS_CHANGE} is imported by ${toChange.join(", ")}`);
  const toProducers = importers(files, PRODUCERS);
  if (!same(toProducers, [DOORWAY]))
    violations.push(`${PRODUCERS} is imported by ${toProducers.join(", ")}`);
  const api = packages.find((info) => info.name === "@asym/api");
  const targets = Object.values(
    (api?.exports ?? {}) as Record<string, unknown>,
  );
  for (const hidden of [
    "./src/auth/address-change.ts",
    "./src/auth/doorway-producers.ts",
  ])
    if (targets.includes(hidden))
      violations.push(`@asym/api exports ${hidden}`);
  const doorwayUsers = [...files]
    .filter(([, source]) => /from\s+"@asym\/api\/auth\/doorway"/.test(source))
    .map(([file]) => file);
  if (!same(doorwayUsers, LINK_ROUTES))
    violations.push(
      `@asym/api/auth/doorway is imported by ${doorwayUsers.join(", ")}`,
    );
  return violations;
}
