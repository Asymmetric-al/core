import { useId } from "react";
import type { ReactNode } from "react";

export function WayTo({
  title,
  description,
  children,
}: {
  title: string;
  description: string;
  children: ReactNode;
}) {
  const headingId = useId();

  return (
    <section
      aria-labelledby={headingId}
      className="flex flex-col items-start gap-2"
    >
      <h2 id={headingId} className="text-lg font-semibold tracking-tight">
        {title}
      </h2>
      <p className="max-w-prose text-sm text-muted-foreground">{description}</p>
      {children}
    </section>
  );
}
