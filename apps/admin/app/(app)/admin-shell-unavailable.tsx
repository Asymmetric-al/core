"use client";

import { useTenantRouter } from "@asym/auth/tenant-navigation";
import { Button } from "@asym/ui/components/shadcn/button";
import {
  Card,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@asym/ui/components/shadcn/card";

export function AdminShellUnavailable({ message }: { message: string }) {
  const router = useTenantRouter();

  return (
    <main className="flex min-h-dvh items-center justify-center bg-muted px-4 py-8">
      <Card role="alert" className="w-full max-w-md">
        <CardHeader>
          <CardTitle>
            <h1 className="text-xl font-semibold tracking-tight">
              Mission Control is temporarily unavailable
            </h1>
          </CardTitle>
          <CardDescription>{message}</CardDescription>
        </CardHeader>
        <CardFooter className="flex-wrap gap-2">
          <Button type="button" onClick={() => router.refresh()}>
            Try again
          </Button>
        </CardFooter>
      </Card>
    </main>
  );
}
