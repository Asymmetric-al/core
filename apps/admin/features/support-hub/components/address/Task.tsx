import type { ReactNode } from "react";

export function Task({
  children,
  title,
}: {
  children: ReactNode;
  title: string;
}) {
  return (
    <div className="flex min-w-0 flex-col items-start gap-3">
      <h3
        tabIndex={-1}
        className="rounded-sm font-semibold outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
      >
        {title}
      </h3>
      {children}
    </div>
  );
}
