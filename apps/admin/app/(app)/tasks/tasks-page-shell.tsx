import { PageShell } from "@asym/ui/components/primitives/page-shell";
import type { ReactNode, Ref } from "react";

export function TasksPageShell({
  children,
  headingRef,
}: {
  children: ReactNode;
  headingRef?: Ref<HTMLHeadingElement>;
}) {
  return (
    <PageShell
      title="Tasks"
      description="Mission Control flags these tasks for follow-up. When a record is linked, open it to resolve the issue. Close a monthly gift follow-up here once it is dealt with. Team to-dos are no longer available here."
      density="compact"
    >
      <section
        aria-labelledby="needs-attention-heading"
        className="flex flex-col gap-4"
      >
        <h2
          id="needs-attention-heading"
          ref={headingRef}
          tabIndex={-1}
          className="text-lg font-semibold outline-none"
        >
          Needs attention
        </h2>
        {children}
      </section>
    </PageShell>
  );
}
