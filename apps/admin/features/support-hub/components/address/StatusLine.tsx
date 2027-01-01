import type { Ref } from "react";

export function StatusLine({
  children,
  ref,
}: {
  children: string;
  ref?: Ref<HTMLParagraphElement>;
}) {
  return (
    <p
      ref={ref}
      tabIndex={-1}
      className="w-fit rounded-sm text-sm leading-relaxed outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
    >
      {children}
    </p>
  );
}
