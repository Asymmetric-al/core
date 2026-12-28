import { registerHooks } from "node:module";

const SERVER_BUILDS: readonly (readonly [client: string, server: string])[] = [
  ["/node_modules/react/index.js", "/node_modules/react/react.react-server.js"],
  [
    "/node_modules/react/jsx-runtime.js",
    "/node_modules/react/jsx-runtime.react-server.js",
  ],
  [
    "/node_modules/react/jsx-dev-runtime.js",
    "/node_modules/react/jsx-dev-runtime.react-server.js",
  ],
  [
    "/node_modules/react-dom/index.js",
    "/node_modules/react-dom/react-dom.react-server.js",
  ],
  [
    "/next/dist/client/components/navigation.js",
    "/next/dist/client/components/navigation.react-server.js",
  ],
];

function serverBuildOf(url: string): string {
  const build = SERVER_BUILDS.find(([client]) => url.endsWith(client));

  return build ? `${url.slice(0, -build[0].length)}${build[1]}` : url;
}

registerHooks({
  resolve(specifier, context, nextResolve) {
    const resolved = nextResolve(specifier, context);

    return { ...resolved, url: serverBuildOf(resolved.url) };
  },
});
