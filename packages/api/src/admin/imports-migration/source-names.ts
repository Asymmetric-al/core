import type { PeopleFieldCatalog } from "./import-owners";
import type { SourceNamespace } from "./source-binding-ports";
import type { KnownSource } from "./source-namespaces";

export const MAIN_INSTALLATION = "main";

const SOURCE_SYSTEM = /^[a-z][a-z0-9_]{0,79}$/;

export const sourceFields = ({
  fields,
}: Pick<PeopleFieldCatalog, "fields">): readonly string[] =>
  fields.flatMap(({ key, kind }) => (kind === "source_id" ? [key] : []));

export function sourceSystemOf(name: string): string | undefined {
  const letters = name.normalize("NFKD").replaceAll(/\p{M}/gu, "");

  if (/[^\p{ASCII}]/u.test(letters)) {
    return undefined;
  }

  const system = letters
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/g, "_")
    .replaceAll(/^_|_$/g, "");

  return SOURCE_SYSTEM.test(system) ? system : undefined;
}

const lettersOf = (system: string) =>
  system.replaceAll(/(?<=[a-z])_|_(?=[a-z])/g, "");

export function matchesSourceLabel(name: string, label: string): boolean {
  const wanted = sourceSystemOf(name);
  const saved = sourceSystemOf(label);

  return (
    wanted !== undefined &&
    saved !== undefined &&
    !label.includes("(") &&
    lettersOf(wanted) === lettersOf(saved)
  );
}

export function sameSystem(
  sources: readonly KnownSource[],
  sourceSystem: string,
): KnownSource | undefined {
  const alike = sources.filter(
    ({ namespace: { sourceSystem: known, installation, mode } }) =>
      installation === MAIN_INSTALLATION &&
      mode === "live" &&
      lettersOf(known) === lettersOf(sourceSystem),
  );

  return (
    alike.find(({ namespace }) => namespace.sourceSystem === sourceSystem) ??
    alike[0]
  );
}

export function sourceLabel({
  sourceSystem,
  installation,
  mode,
}: Pick<SourceNamespace, "sourceSystem" | "installation" | "mode">): string {
  const words = sourceSystem.replaceAll("_", " ").trim();
  const name = `${words.charAt(0).toUpperCase()}${words.slice(1)}`;

  const details = [
    ...(installation === MAIN_INSTALLATION ? [] : [installation]),
    ...(mode === "test" ? ["test"] : []),
  ];

  return details.length === 0 ? name : `${name} (${details.join(", ")})`;
}
