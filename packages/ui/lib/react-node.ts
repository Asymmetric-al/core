import { use } from "react";
import type { ReactNode } from "react";

import { isObjectValue, isTruthValue } from "./guards";

export type FlatReactChild = {
  key: string;
  node: ReactNode;
};

function isIterableNode(
  value: ReactNode,
): value is object & Iterable<ReactNode> {
  return (
    typeof value === "object" &&
    value !== null &&
    Symbol.iterator in value &&
    typeof value[Symbol.iterator] === "function"
  );
}

export function useFlatReactNodes(children: ReactNode): FlatReactChild[] {
  const out: FlatReactChild[] = [];
  const root = { node: children, prefix: "", index: 0 };
  const pending = [root];

  for (let entry = pending.pop(); entry !== undefined; entry = pending.pop()) {
    const { node: child, prefix, index } = entry;
    const node = isObjectValue(child) && "then" in child ? use(child) : child;

    if (node === null || node === undefined || isTruthValue(node)) {
      continue;
    }

    const position = `${prefix}${index}`;

    if (isIterableNode(node)) {
      const nested = [...node];
      const parent = entry === root ? "" : `${position}.`;

      for (let i = nested.length - 1; i >= 0; i -= 1) {
        pending.push({ node: nested[i], index: i, prefix: parent });
      }

      continue;
    }

    const key =
      isObjectValue(node) && "key" in node && node.key !== null
        ? `${prefix}$${node.key}`
        : position;

    out.push({ key, node });
  }

  return out;
}

export function isEmptyNode(node: ReactNode): boolean {
  return (
    node === null ||
    node === undefined ||
    node === false ||
    node === "" ||
    node === 0 ||
    node === 0n ||
    Number.isNaN(node)
  );
}
