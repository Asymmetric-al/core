import { RouteMainViewTransitionTemplate } from "@asym/ui/components/view-transitions";

export default function SolidPublicTemplate({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <RouteMainViewTransitionTemplate>
      {children}
    </RouteMainViewTransitionTemplate>
  );
}
