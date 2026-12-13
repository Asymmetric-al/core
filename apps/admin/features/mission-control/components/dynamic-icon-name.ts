export function pascalToKebab(str: string): string {
  return str
    .replaceAll(/([a-z0-9])([A-Z])/g, "$1-$2")
    .replaceAll(/([A-Za-z])([0-9])/g, "$1-$2")
    .toLowerCase();
}

export function resolveDynamicIconKebabName<T extends Record<string, unknown>>(
  name: string,
  importKeys: T,
): Extract<keyof T, string> | null {
  if (name in importKeys) {
    return name as Extract<keyof T, string>;
  }

  const converted = pascalToKebab(name);

  if (converted in importKeys) {
    return converted as Extract<keyof T, string>;
  }

  // Lucide's dynamic dictionary uses the canonical name, unlike its legacy
  // static export alias. Preserve existing Mission Control string consumers.
  if (name === "XCircle" && "circle-x" in importKeys) {
    return "circle-x" as Extract<keyof T, string>;
  }

  return null;
}
