import Loading from "./loading";
import PageClient from "./page-client";
import { PortalPage } from "../portal-page";

export default function Page() {
  return (
    <PortalPage fallback={<Loading />}>
      <PageClient />
    </PortalPage>
  );
}
