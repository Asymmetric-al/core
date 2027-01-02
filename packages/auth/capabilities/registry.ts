import { deepFreeze } from "./freeze";

export type CapabilityMeta = {
  readonly label: string;
  readonly description: string;
  readonly domain: string;
  readonly source: "code";
};

export const CAPABILITY_KEY_PATTERN = /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/;

export const CAPABILITY_REGISTRY = deepFreeze({
  "contributions.view_detail": {
    label: "View contribution detail",
    description: "Open a contribution and read its detail and history.",
    domain: "contributions",
    source: "code",
  },
  "contributions.request_corrections": {
    label: "Request contribution corrections",
    description: "Submit a correction request for an approver to review.",
    domain: "contributions",
    source: "code",
  },
  "contributions.manage_table_preferences": {
    label: "Manage contribution table preferences",
    description: "Save personal column and filter preferences.",
    domain: "contributions",
    source: "code",
  },
  "contributions.apply_corrections": {
    label: "Apply contribution corrections",
    description: "Apply metadata, relink and allocation corrections directly.",
    domain: "contributions",
    source: "code",
  },
  "contributions.manage_receipts": {
    label: "Manage receipts",
    description: "Resend and correct contribution receipts.",
    domain: "contributions",
    source: "code",
  },
  "contributions.approve_corrections": {
    label: "Approve contribution corrections",
    description: "Approve or reject correction requests raised by others.",
    domain: "contributions",
    source: "code",
  },
  "contributions.run_refunds": {
    label: "Run refunds",
    description: "Issue refunds through the payment provider.",
    domain: "contributions",
    source: "code",
  },
  "contributions.use_provider_actions": {
    label: "Use provider actions",
    description: "Run payment-provider actions such as event replay.",
    domain: "contributions",
    source: "code",
  },
  "contributions.manage_settings": {
    label: "Manage contribution settings",
    description: "Change tenant contribution and approval policy settings.",
    domain: "contributions",
    source: "code",
  },
  "accounting.view": {
    label: "View accounting",
    description:
      "Open Accounting and read where setup stands for a legal entity, and its bank activity.",
    domain: "accounting",
    source: "code",
  },
  "accounting.manage_setup": {
    label: "Manage accounting setup",
    description:
      "Start accounting setup for a legal entity, prepare, abandon or approve its books in Asym, change their accounts and board designations, choose the funds for gifts toward its missionaries, soft close or reopen its months, connect the outside company that keeps its books, and import bank statements or confirm bank activity by hand.",
    domain: "accounting",
    source: "code",
  },
  "accounting.confirm_policy": {
    label: "Confirm accounting rules",
    description:
      "Confirm how a legal entity’s gifts are recorded in its books.",
    domain: "accounting",
    source: "code",
  },
  "accounting.release": {
    label: "Release gifts to the books",
    description:
      "Release checked gifts of one month to a legal entity’s books in Asym.",
    domain: "accounting",
    source: "code",
  },
  "accounting.adjust_closed_periods": {
    label: "Adjust soft-closed months",
    description:
      "Record reconciling and adjusting entries in a soft-closed month of the books in Asym, and let a release in.",
    domain: "accounting",
    source: "code",
  },
  "accounting.open_closed_periods": {
    label: "Open hard-closed months fully",
    description:
      "Open a hard-closed month of the books in Asym fully, instead of back to soft closed.",
    domain: "accounting",
    source: "code",
  },
  "field_accounts.view": {
    label: "View Field Accounts",
    description:
      "Open Field Accounts and read whether they have started for a legal entity.",
    domain: "field_accounts",
    source: "code",
  },
  "field_accounts.view_assignments": {
    label: "View support assignments",
    description:
      "Read the support assignments of a legal entity and the currency of their Field Accounts.",
    domain: "field_accounts",
    source: "code",
  },
  "field_accounts.manage_assignments": {
    label: "Create support assignments",
    description:
      "Confirm the currency a legal entity’s Field Accounts use, and create a support assignment with its Field Account.",
    domain: "field_accounts",
    source: "code",
  },
  "field_accounts.manage_people": {
    label: "Manage people on support assignments",
    description:
      "Record who takes part in a support assignment, and give or withdraw a missionary’s access to it.",
    domain: "field_accounts",
    source: "code",
  },
  "field_accounts.manage_publication": {
    label: "Choose what missionaries see",
    description:
      "Choose whether missionaries with access see nothing, recorded activity alone, or also the support balance for each currency.",
    domain: "field_accounts",
    source: "code",
  },
  "field_accounts.close_cycles": {
    label: "Close support cycles",
    description:
      "Review and close the support cycles of a legal entity, read what closed cycles say, and choose how often cycles close.",
    domain: "field_accounts",
    source: "code",
  },
  "field_accounts.view_integrity": {
    label: "View account checks",
    description:
      "Read what Asym’s checks of a legal entity’s Field Accounts found, what each problem affects, and what was done about it.",
    domain: "field_accounts",
    source: "code",
  },
  "field_accounts.repair_integrity": {
    label: "Add a missing gift to its accounts",
    description:
      "Have a gift that a check found missing counted in its Field Accounts, the way every other gift is counted.",
    domain: "field_accounts",
    source: "code",
  },
  "field_accounts.manage_records": {
    label: "Manage how long records are kept",
    description:
      "Read how long a legal entity’s support and expense records are kept, choose a supported period, and place or release a hold.",
    domain: "field_accounts",
    source: "code",
  },
  "field_accounts.prepare_opening": {
    label: "Prepare the start of Field Accounts",
    description:
      "Prepare the opening of a legal entity’s Field Accounts, and compare it with the real gifts. It starts nothing.",
    domain: "field_accounts",
    source: "code",
  },
  "field_accounts.start": {
    label: "Start Field Accounts",
    description:
      "Start a legal entity’s Field Accounts once for one currency after the final review. Only rehearsals with sample data are available.",
    domain: "field_accounts",
    source: "code",
  },
  "field_accounts.correct_opening": {
    label: "Correct the opening of Field Accounts",
    description:
      "Review earlier gifts and record corrections for a legal entity after Field Accounts start.",
    domain: "field_accounts",
    source: "code",
  },
  "field_accounts.view_own": {
    label: "View your own support account",
    description:
      "Open the support accounts a finance user gave this missionary access to.",
    domain: "field_accounts",
    source: "code",
  },
  "expenses.manage_program": {
    label: "Set up expenses",
    description:
      "Open a legal entity’s expense setup and work on it. Turning it on, naming its reviewer and turning it off each need their own permission.",
    domain: "expenses",
    source: "code",
  },
  "expenses.activate_program": {
    label: "Turn on expenses",
    description:
      "Turn on a legal entity’s Expense Program, or put a changed setup into effect.",
    domain: "expenses",
    source: "code",
  },
  "expenses.assign_reviewer": {
    label: "Choose the expense reviewer",
    description: "Choose who reviews a legal entity’s expenses.",
    domain: "expenses",
    source: "code",
  },
  "expenses.cancel_program": {
    label: "Turn off expenses",
    description:
      "Turn off a legal entity’s Expense Program, or drop a start that is still to come.",
    domain: "expenses",
    source: "code",
  },
  "expenses.review": {
    label: "Review expenses",
    description:
      "Be named as the reviewer of a legal entity’s expenses, see the expenses people have sent, and approve, decline or ask about those sent to you. Never your own.",
    domain: "expenses",
    source: "code",
  },
  "expenses.reimburse": {
    label: "Hand over reimbursements",
    description:
      "Prepare payment packages for approved expenses, record that you handed them over outside Asym, and record payments and money that came back. Never for your own expenses.",
    domain: "expenses",
    source: "code",
  },
  "expenses.submit_own": {
    label: "Send your own expenses",
    description:
      "Enter an expense you paid yourself, and send it to your organization’s finance team. It shows and changes your own expenses only.",
    domain: "expenses",
    source: "code",
  },
  "crm.gift_history.manage_view_defaults": {
    label: "Manage gift history view defaults",
    description: "Set the tenant-wide default gift history views.",
    domain: "crm",
    source: "code",
  },
  "admin.dashboard.access": {
    label: "Access Mission Control",
    description: "Open the Mission Control admin dashboard.",
    domain: "admin",
    source: "code",
  },
  "admin.crm.manage": {
    label: "Manage CRM records",
    description: "Create and edit people, households and CRM records.",
    domain: "admin",
    source: "code",
  },
  "admin.gifts.manage": {
    label: "Manage gifts",
    description: "Work with gifts and giving records in Mission Control.",
    domain: "admin",
    source: "code",
  },
  "admin.reports.view": {
    label: "View reports",
    description: "Read Mission Control reports.",
    domain: "admin",
    source: "code",
  },
  "permissions.view": {
    label: "View permissions",
    description: "Read the capability registry, bundles and grants.",
    domain: "permissions",
    source: "code",
  },
  "permissions.propose_widening": {
    label: "Propose projection widenings",
    description: "Propose a widening for a second person to approve.",
    domain: "permissions",
    source: "code",
  },
  "permissions.approve_widening": {
    label: "Approve projection widenings",
    description: "Approve or reject a widening proposed by someone else.",
    domain: "permissions",
    source: "code",
  },
  "people.manage_members": {
    label: "Manage members",
    description:
      "Invite members, change a member's role or administrator flag, and revoke a membership.",
    domain: "people",
    source: "code",
  },
  "people.erase": {
    label: "Erase a person",
    description: "Erase a person's records in this organization.",
    domain: "people",
    source: "code",
  },
  "sites.manage": {
    label: "Manage Sites",
    description:
      "Create, deactivate and reactivate Sites, verify domains and set the account brand.",
    domain: "sites",
    source: "code",
  },
  "payments.manage_account": {
    label: "Manage the payment account",
    description: "Start payment-account onboarding.",
    domain: "payments",
    source: "code",
  },
  "web_studio.edit": {
    label: "Edit in Web Studio",
    description: "Edit drafts, upload media and delete media assets.",
    domain: "web_studio",
    source: "code",
  },
  "web_studio.publish": {
    label: "Publish in Web Studio",
    description: "Publish and withdraw content, and contain media.",
    domain: "web_studio",
    source: "code",
  },
  "updates.review": {
    label: "Review updates",
    description:
      "Approve or reject missionary updates and profile revisions, and withdraw others'.",
    domain: "updates",
    source: "code",
  },
  "safety.restrict_publication": {
    label: "Restrict publication",
    description:
      "Restrict a worker's publication or lift it, set a worker's identity, and change the publication policy.",
    domain: "safety",
    source: "code",
  },
  "care.access": {
    label: "Member care",
    description: "Read and write member-care notes.",
    domain: "care",
    source: "code",
  },
  "workspace_guide.manage": {
    label: "Manage the starting guide",
    description:
      "Write, preview, publish and disable the starting guide missionaries read.",
    domain: "workspace_guide",
    source: "code",
  },
  "workspace_resources.manage": {
    label: "Manage the resource library",
    description:
      "Prepare, publish, correct and withdraw the resources in the organization's library.",
    domain: "workspace_resources",
    source: "code",
  },
  "imports.commit": {
    label: "Run imports",
    description:
      "Issue import uploads, start dry runs, and commit or reverse import batches.",
    domain: "imports",
    source: "code",
  },
  "imports.view": {
    label: "Follow imports",
    description:
      "See the Imports list and each import's status, counts and who started it.",
    domain: "imports",
    source: "code",
  },
  "imports.prepare": {
    label: "Prepare imports",
    description:
      "Upload a file, choose columns and values, make decisions, fix cells and download the file's rows.",
    domain: "imports",
    source: "code",
  },
  "imports.run": {
    label: "Confirm imports",
    description: "Confirm a prepared import so that it runs.",
    domain: "imports",
    source: "code",
  },
  "imports.replace_values": {
    label: "Replace values",
    description: "Let an import replace values that are already in Asym.",
    domain: "imports",
    source: "code",
  },
  "imports.clear_values": {
    label: "Clear values",
    description: "Clear values that are already in Asym through an import.",
    domain: "imports",
    source: "code",
  },
  "imports.reverse": {
    label: "Reverse imports",
    description: "Prepare and confirm the reversal of a finished import.",
    domain: "imports",
    source: "code",
  },
  "imports.switch": {
    label: "Run the Switch",
    description:
      "Make every decision of a Switch, from starting it to closing it.",
    domain: "imports",
    source: "code",
  },
  "eve.manage": {
    label: "Manage Eve retention",
    description:
      "Store and abandon Eve replay artifacts, and set or clear Eve retention holds, in this organization.",
    domain: "eve",
    source: "code",
  },
  "partners.add": {
    label: "Add partners",
    description:
      "Record a new partner of your own ministry in this organization: a new person and their partnership with your missionary assignment.",
    domain: "partners",
    source: "code",
  },
  "system_messages.reply.manage": {
    label: "Check reply addresses",
    description:
      "Confirm a mailbox with a code, and test an address that people answer to. This right does not change where mail goes.",
    domain: "system_messages",
    source: "code",
  },
} as const satisfies Record<string, CapabilityMeta>);

export type Capability = keyof typeof CAPABILITY_REGISTRY;
