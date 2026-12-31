import type { ReactNode } from "react";
import { CrmNavigation } from "./navigation";

export default function Layout({
  children,
  drawer,
}: {
  children: ReactNode;
  drawer: ReactNode;
}) {
  return (
    <>
      <CrmNavigation />
      {children}
      {drawer}
    </>
  );
}
