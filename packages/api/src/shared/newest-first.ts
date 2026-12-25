export function newestFirst<K extends string>(column: K) {
  return (
    left: { id: string } & Record<K, string | null>,
    right: { id: string } & Record<K, string | null>,
  ) => {
    const leftAt = left[column];
    const rightAt = right[column];

    if (leftAt === rightAt) {
      return left.id < right.id ? -1 : 1;
    }

    if (leftAt === null) {
      return -1;
    }

    return rightAt === null || leftAt < rightAt ? 1 : -1;
  };
}
