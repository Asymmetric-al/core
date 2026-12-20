import { loadSupportTicketIntake } from "@asym/api/admin/support/loaders";
import { PageShell } from "@asym/ui/components/primitives/page-shell";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@asym/ui/components/shadcn/card";
import { Suspense } from "react";

import { NewTicketForm } from "./new-ticket-form";
import { shouldRethrowSupportLoadError } from "../../../../../features/support-hub/components/workspace/support-load-error";
import { SupportLoadErrorState } from "../../../../../features/support-hub/components/workspace/SupportLoadErrorState";
import { SupportSubNav } from "../../../../../features/support-hub/components/workspace/SupportSubNav";

async function TicketIntake() {
  let model;

  try {
    model = await loadSupportTicketIntake();
  } catch (error) {
    if (shouldRethrowSupportLoadError(error)) {
      throw error;
    }
  }

  return (
    <PageShell
      title="New support ticket"
      description="Capture a request and route it to the right support track."
    >
      <SupportSubNav section="tickets" />
      {model ? (
        <div className="mt-6 flex flex-col gap-6 xl:flex-row">
          <Card className="min-w-0 xl:grow xl:basis-0">
            <CardHeader>
              <CardTitle>Ticket intake</CardTitle>
              <CardDescription>
                Capture the required details and route the ticket to the right
                support track.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <NewTicketForm
                contacts={model.contacts.map((contact) => ({
                  email: contact.email,
                  id: contact.id,
                  name: contact.name,
                }))}
                queues={model.queues}
              />
            </CardContent>
          </Card>

          <Card className="min-w-0 xl:shrink-0 xl:basis-80">
            <CardHeader>
              <CardTitle>Track hints</CardTitle>
              <CardDescription>
                Use these to route the first touch.
              </CardDescription>
            </CardHeader>
            <CardContent className="grid grid-cols-1 gap-3 sm:grid-cols-3 xl:grid-cols-1">
              {model.queues.map((queue) => (
                <div className="rounded-2xl bg-muted p-3" key={queue.id}>
                  <p className="text-sm font-bold">{queue.label}</p>
                  <p className="mt-1 text-xs leading-5 text-muted-foreground">
                    {queue.description}
                  </p>
                </div>
              ))}
            </CardContent>
          </Card>
        </div>
      ) : (
        <SupportLoadErrorState
          title="Ticket intake couldn’t be loaded"
          description="Contacts and support tracks are temporarily unavailable. Try again in a moment."
        />
      )}
    </PageShell>
  );
}

export default function NewSupportTicketPage() {
  return (
    <Suspense fallback={<p role="status">Loading ticket intake…</p>}>
      <TicketIntake />
    </Suspense>
  );
}

export const metadata = { title: "New support ticket" };
