import { supportHubReadModel } from "@asym/database/collections/support-workspace";
import React from "react";
import { createRoot } from "react-dom/client";

import { NewTicketForm } from "../../../apps/admin/app/(app)/support/tickets/new/new-ticket-form";
import SupportTicketsPage from "../../../apps/admin/app/(app)/support/tickets/page";

import { SupportControlLayouts } from "./support-control-layouts";

import "virtual:base-ui-styles";

const filterPage = await SupportTicketsPage({
  searchParams: Promise.resolve({
    queueId: "donor_care",
    status: "waiting",
    search: "receipt",
  }),
});

const layout = new URLSearchParams(window.location.search).get("layout");

const root = document.querySelector("#root");

if (!root) {
  throw new Error("Fixture root is missing");
}

createRoot(root).render(
  layout ? (
    <SupportControlLayouts surface={layout} />
  ) : (
    <main className="mx-auto max-w-3xl space-y-8 p-6">
      <section id="intake">
        <h1 className="mb-4 text-xl font-semibold">Support intake</h1>
        <NewTicketForm
          contacts={[
            {
              id: "contact-1",
              name: "Ada Lovelace",
              email: "ada@example.test",
            },
          ]}
          queues={supportHubReadModel.queues}
        />
      </section>
      <section id="filters">{filterPage}</section>
    </main>
  ),
);
