import { Fragment, isValidElement, Suspense } from "react";
import type { ReactNode } from "react";

type AsyncComponent = (props: unknown) => Promise<ReactNode>;

function isAsyncComponent(type: unknown): type is AsyncComponent {
  return (
    typeof type === "function" && type.constructor.name === "AsyncFunction"
  );
}

export async function resolveAsyncElement(node: ReactNode): Promise<ReactNode> {
  if (Array.isArray(node)) {
    return await Promise.all(
      node.map((child: ReactNode) => resolveAsyncElement(child)),
    );
  }

  if (!isValidElement<{ children?: ReactNode }>(node)) {
    return await node;
  }

  if (node.type === Suspense || node.type === Fragment) {
    return await resolveAsyncElement(node.props.children);
  }

  if (isAsyncComponent(node.type)) {
    return await resolveAsyncElement(await node.type(node.props));
  }

  return node;
}
