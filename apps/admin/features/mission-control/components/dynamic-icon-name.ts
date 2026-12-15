export function pascalToKebab(str: string): string {
  return str
    .replaceAll(/([a-z0-9])([A-Z])/g, "$1-$2")
    .replaceAll(/([A-Za-z])([0-9])/g, "$1-$2")
    .toLowerCase();
}

function isImportKey<T extends Record<string, unknown>>(
  name: string,
  importKeys: T,
): name is Extract<keyof T, string> {
  return name in importKeys;
}

export function resolveDynamicIconKebabName<T extends Record<string, unknown>>(
  name: string,
  importKeys: T,
): Extract<keyof T, string> | null {
  if (isImportKey(name, importKeys)) {
    return name;
  }

  const converted = pascalToKebab(name);

  if (isImportKey(converted, importKeys)) {
    return converted;
  }

  const canonical = "circle-x";

  // Lucide's dynamic dictionary uses the canonical name, unlike its legacy
  // static export alias. Preserve existing Mission Control string consumers.
  if (name === "XCircle" && isImportKey(canonical, importKeys)) {
    return canonical;
  }

  return null;
}
