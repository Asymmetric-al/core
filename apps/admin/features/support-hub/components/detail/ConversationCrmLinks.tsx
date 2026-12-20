"use client";

import { TenantLink as Link } from "@asym/auth/tenant-navigation";
import { buttonVariants } from "@asym/ui/components/shadcn/button";
import { ExternalLink } from "lucide-react";

import { buildCrmLinks } from "./conversation-crm-links";

import type { SupportContactRef } from "../../types";

interface ConversationCrmLinksProps {
  contact: SupportContactRef | null;
  donorEmail?: string | null;
}

/**
 * Renders the CRM-ready deep-link chips below the donor identity block.
 * Phase 7 keeps these intentionally light — every chip points at an
 * existing Mission Control route (`/crm`, `/contributions`) using a query
 * filter so the chip is safe even before CRM linkage is fully populated.
 *
 * Phase 8 will swap these for typed `/{section}/{id}` deep-links once the
 * underlying detail routes ship; the helper keeps the contract identical.
 */
export function ConversationCrmLinks({
  contact,
  donorEmail,
}: ConversationCrmLinksProps) {
  const links = buildCrmLinks(contact, donorEmail ?? null);

  if (links.length === 0) {
    return null;
  }

  return (
    <ul
      className="mt-2 flex flex-wrap items-center gap-1.5"
      aria-label="CRM cross-references"
    >
      {links.map((link) => (
        <li key={link.key}>
          <Link
            href={link.href}
            prefetch={false}
            title={link.description}
            className={buttonVariants({ variant: "outline", size: "xs" })}
          >
            {link.icon}
            {link.label}
            <ExternalLink
              aria-hidden="true"
              className="size-3 text-muted-foreground"
            />
          </Link>
        </li>
      ))}
    </ul>
  );
}
