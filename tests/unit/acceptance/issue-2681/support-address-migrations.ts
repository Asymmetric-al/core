import path from "node:path";

import { migration } from "../issue-2675/harness";

const filesOf = (suffixes: readonly string[]) =>
  suffixes.map((suffix) => path.basename(migration(suffix)));

export const SUPPORT_ADDRESSES_NEWEST_FIRST = filesOf([
  "_al1806_reply_route_checks",
  "_al1806_reply_mailboxes",
]);

export const SAVED_ROUTES = path.basename(
  migration("_al1806_legacy_route_safety"),
);

export const RECEIVING_ONLY_NEWEST_FIRST = [
  ...SUPPORT_ADDRESSES_NEWEST_FIRST,
  ...filesOf(["_al1806_receiving_mail", "_al1806_receiving_connection"]),
];

export const RECEIVING_NEWEST_FIRST = [
  ...RECEIVING_ONLY_NEWEST_FIRST,
  SAVED_ROUTES,
];
