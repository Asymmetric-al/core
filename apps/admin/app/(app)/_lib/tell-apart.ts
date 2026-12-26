export function tellApart(items: readonly { id: string; name: string }[]) {
  const counts = new Map<string, number>();

  for (const { name } of items) {
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }

  return new Map(
    items.map(({ id, name }) => [
      id,
      (counts.get(name) ?? 0) > 1 ? `${name} (${id.slice(0, 8)})` : name,
    ]),
  );
}
