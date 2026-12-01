"use client";

import { Button, buttonVariants } from "@asym/ui/components/shadcn/button";
import { Card, CardContent } from "@asym/ui/components/shadcn/card";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@asym/ui/components/shadcn/dialog";
import Link from "next/link";
import { useRef, useState } from "react";

export default function SignStudioPublicSigningPage() {
  const [completed, setCompleted] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);

  return (
    <div className="min-h-dvh bg-muted px-4 pb-16 pt-28 sm:px-6 sm:pt-32">
      <div className="mx-auto max-w-2xl">
        <h1 className="text-balance text-3xl font-semibold tracking-tight sm:text-4xl">
          Document signing preview
        </h1>
        <p className="mt-3 max-w-prose text-pretty leading-relaxed text-muted-foreground">
          This sample shows how a signature appears on a document. If you need
          to sign an agreement, ask the sender for the signing link.
        </p>
        <Card className="mt-8">
          <CardContent className="space-y-5">
            <div className="space-y-2">
              <h2
                ref={heading}
                tabIndex={-1}
                className="text-xl font-semibold tracking-tight"
              >
                {completed ? "Preview complete" : "Sample agreement"}
              </h2>
              <p className="text-sm leading-relaxed text-muted-foreground">
                {completed
                  ? "The sample signature is shown below. No document was signed or sent."
                  : "Try the signature field with the sample name provided."}
              </p>
            </div>
            <div className="space-y-2 border-y border-border py-5">
              <p className="text-sm font-medium">Signature</p>
              <p
                className={
                  completed
                    ? "break-words font-serif text-3xl italic"
                    : "text-sm text-muted-foreground"
                }
              >
                {completed ? "John Doe" : "No sample signature applied"}
              </p>
            </div>
            <Dialog>
              {completed ? (
                <Link
                  className={buttonVariants({ variant: "outline" })}
                  href="/"
                >
                  Return home
                </Link>
              ) : (
                <DialogTrigger render={<Button />}>
                  Preview signature
                </DialogTrigger>
              )}
              <DialogContent finalFocus={completed ? heading : undefined}>
                <DialogHeader>
                  <DialogTitle>Preview a sample signature</DialogTitle>
                  <DialogDescription>
                    Applying this name updates the preview on this page.
                  </DialogDescription>
                </DialogHeader>
                <p className="rounded-lg border border-border px-4 py-6 text-center font-serif text-3xl italic">
                  John Doe
                </p>
                <DialogFooter>
                  <DialogClose render={<Button variant="outline" />}>
                    Cancel
                  </DialogClose>
                  <DialogClose
                    render={<Button />}
                    onClick={() => setCompleted(true)}
                  >
                    Apply sample signature
                  </DialogClose>
                </DialogFooter>
              </DialogContent>
            </Dialog>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
