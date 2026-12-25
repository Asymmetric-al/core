import { Card } from "@asym/ui/components/shadcn/card";
import type { ReactNode } from "react";

export function CheckoutFrame({
  title,
  busy = false,
  children,
}: {
  title: string;
  busy?: boolean;
  children: ReactNode;
}) {
  return (
    <div
      data-checkout-gift=""
      aria-busy={busy || undefined}
      className="min-h-dvh bg-background pb-24 pt-24 font-sans tabular-nums"
    >
      <div className="container mx-auto max-w-2xl px-4">
        <Card className="flex flex-col gap-6 p-6">
          <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
          {children}
        </Card>
      </div>
    </div>
  );
}
