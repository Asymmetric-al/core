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

import type { ReactNode } from "react";

interface SupportLoadErrorStateProps {
  title: string;
  description: string;
  actions?: ReactNode;
}

export function SupportLoadErrorState({
  title,
  description,
  actions,
}: SupportLoadErrorStateProps) {
  const router = useTenantRouter();

  return (
    <Card role="alert">
      <CardHeader>
        <CardTitle>{title}</CardTitle>
        <CardDescription>{description}</CardDescription>
      </CardHeader>
      <CardFooter className="flex-wrap gap-2">
        <Button type="button" onClick={() => router.refresh()}>
          Try again
        </Button>
        {actions}
      </CardFooter>
    </Card>
  );
}
