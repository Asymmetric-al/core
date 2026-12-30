import type { Metadata } from "next";
import { ListPage } from "../list-page";
import { CRM_LISTS } from "../list-routes";

export const metadata: Metadata = { title: CRM_LISTS.churches.title };

export default function Page() {
  return <ListPage scope="churches" />;
}
