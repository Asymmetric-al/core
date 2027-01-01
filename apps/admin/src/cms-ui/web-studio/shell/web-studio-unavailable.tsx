"use client";

import { reloadDocument } from "@asym/database/document-reload";
import { Button, buttonVariants } from "@asym/ui/components/shadcn/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
} from "@asym/ui/components/shadcn/card";

import { MissionControlLink } from "./mission-control-link";

export function WebStudioUnavailable() {
  return (
    <main className="flex min-h-dvh items-center justify-center bg-background p-6 text-foreground">
      <Card className="w-full max-w-lg">
        <CardHeader>
          <h1 className="text-2xl font-semibold tracking-tight">
            Web Studio can’t open right now
          </h1>
          <CardDescription>
            Try again in a moment. If this keeps happening, ask your
            administrator to check your access.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-wrap gap-3">
          <Button onClick={reloadDocument}>Try again</Button>
          <MissionControlLink
            className={buttonVariants({ variant: "outline" })}
          >
            Back to Mission Control
          </MissionControlLink>
        </CardContent>
      </Card>
    </main>
  );
}
