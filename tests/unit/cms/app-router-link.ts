import { createRequire, registerHooks } from "node:module";

const ownCopy = createRequire(import.meta.url).resolve(
  "next/dist/compiled/react-server-dom-webpack/client.node",
);

registerHooks({
  resolve: (name, context, next) =>
    next(name === "react-server-dom-webpack/client" ? ownCopy : name, context),
});

const { default: AppRouterLink } =
  await import("next/dist/client/app-dir/link");

export default AppRouterLink;
