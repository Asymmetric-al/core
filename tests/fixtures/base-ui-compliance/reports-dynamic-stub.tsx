import { lazy, Suspense } from "react";

import type { ComponentType, ReactNode } from "react";

export default function dynamic<Props extends object>(
  load: () => Promise<ComponentType<Props>>,
  { loading }: { loading: () => ReactNode },
) {
  const Loaded = lazy(async () => ({ default: await load() }));

  return function DynamicBoundary(props: Props) {
    return (
      <Suspense fallback={loading()}>
        <Loaded {...props} />
      </Suspense>
    );
  };
}
