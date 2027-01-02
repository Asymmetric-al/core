import type { ReactNode } from "react";

export function Facts({ children }: { children: ReactNode }) {
  return (
    <dl className="grid gap-x-6 gap-y-3 text-sm sm:grid-cols-3 sm:gap-y-2">
      {children}
    </dl>
  );
}

export function Fact({
  term,
  children,
}: {
  term: string;
  children: ReactNode;
}) {
  return (
    <div className="min-w-0 sm:col-span-3 sm:grid sm:grid-cols-subgrid">
      <dt className="text-muted-foreground">{term}</dt>
      <dd className="min-w-0 wrap-anywhere sm:col-span-2">{children}</dd>
    </div>
  );
}
