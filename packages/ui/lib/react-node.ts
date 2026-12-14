import type { ReactNode } from "react";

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
