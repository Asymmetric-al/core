import { expect } from "@playwright/test";
import type { Page, Route } from "@playwright/test";
import { computeCacheBustingSearchParam } from "next/dist/shared/lib/router/utils/cache-busting-search-param";
import sharp from "sharp";
import { z } from "zod";

import { waitForHydratedControl } from "./auth-mail";
import { lateInPlace } from "./late-parts";
import {
  databaseReads,
  rawGet,
  rawGetBytes,
  releaseOrigin,
} from "./public-release";
import type { RawAnswer } from "./public-release";
import { digest, privateWords } from "./public-visitors";
import type { Site, Visitors } from "./public-visitors";
import { requireValue } from "./require-value";

type Headers = Record<string, string>;

export function decode(value: string) {
  return value
    .replaceAll(/(%[\da-f]{2})+/gi, (part) =>
      Buffer.from(part.replaceAll("%", ""), "hex").toString(),
    )
    .replaceAll(/\\u([\da-f]{4})/gi, (_, code: string) =>
      String.fromCodePoint(Number.parseInt(code, 16)),
    )
    .replaceAll(/&#(x[\da-f]+|\d+);/gi, (_, code: string) =>
      String.fromCodePoint(
        code.toLowerCase().startsWith("x")
          ? Number.parseInt(code.slice(1), 16)
          : Number(code),
      ),
    )
    .replaceAll("&amp;", "&")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll(/\\(["\\/])/g, "$1");
}

export function scan(
  world: Visitors,
  site: Site,
  value: string,
  label: string,
) {
  const other = site === world.a ? world.b : world.a;

  const words = [
    ...privateWords,
    other.tenant,
    other.marker,
    other.asset,
    other.site,
    other.host,
    site.user,
    other.user,
    ...world.logins,
    ...world.credentials,
  ];

  let text = value;

  for (let i = 0; i < 4; i++) {
    const lower = text.toLowerCase();

    if (words.some((word) => lower.includes(word.toLowerCase()))) {
      throw new Error(`Private marker in ${label}`);
    }

    const next = decode(text);

    if (next === text) {
      break;
    }

    text = next;
  }
}

function check(
  world: Visitors,
  site: Site,
  answer: Omit<RawAnswer, "body"> & { body: string | Buffer },
  label: string,
) {
  const { body, headers, status } = answer;
  scan(world, site, JSON.stringify(headers), `${label} headers`);
  scan(world, site, body.toString(), `${label} body`);
  expect(headers["set-cookie"]).toBeUndefined();

  return {
    status,
    cache: headers["cache-control"],
    cdn: headers["cdn-cache-control"],
    edge: headers["vercel-cdn-cache-control"],
    vary: headers.vary,
    robots: headers["x-robots-tag"],
    type: headers["content-type"],
    etag: headers.etag,
    modified: headers["last-modified"],
  };
}

function stableMarkup(html: string, chunks = new Set<string>()) {
  return html
    .replaceAll(/\snonce="[^"]*"/g, "")
    .replaceAll(
      /<script\b[^>]*\ssrc="(\/_next\/static\/chunks\/[^"]+)"[^>]*><\/script>/g,
      (_, src: string) => {
        chunks.add(src);

        return "";
      },
    )
    .replaceAll(
      /<link\b[^>]*\srel="stylesheet"[^>]*>|(\/_next\/static\/chunks\/)[\w.-]+(\.(?:js|css)\b)/g,
      (match: string, folder?: string, type?: string) => {
        if (!folder) {
          return match;
        }

        chunks.add(match);

        return `${folder}build${type}`;
      },
    )
    .replaceAll(/<script\b[^>]*>[\s\S]*?<\/script>/g, (tag) =>
      /^<script>(?:\(self\.__next_f=self\.__next_f\|\|\[\]\)\.push\(\[0\]\)|self\.__next_f\.push\(\[1,"(?:[^"\\]|\\.)*"\]\))<\/script>$/.test(
        tag,
      )
        ? ""
        : tag,
    );
}

const revealScripts = new Set<string>();

export function documentMarkup(body: string) {
  const chunks = new Set<string>();
  let html = stableMarkup(body, chunks);

  const reveal =
    /<div hidden id="S:0"><\/div><script>\$RB=\[\];\$RV=(?:(?!<\/script>)[\s\S])*?\$RC\("B:0","S:0"\)<\/script>/.exec(
      html,
    )?.[0];

  if (
    reveal &&
    html.includes('<!--$?--><template id="B:0"></template><!--/$-->')
  ) {
    const timer =
      "<script>requestAnimationFrame(function(){$RT=performance.now()});</script>";

    expect(html).toContain(timer);
    revealScripts.add(reveal);
    expect(revealScripts.size, "identical React reveal scripts").toBe(1);
    html = html
      .replace(reveal, "")
      .replace(
        '<!--$?--><template id="B:0"></template><!--/$-->',
        "<!--$--><!--/$-->",
      )
      .replace(timer, "");
  }

  const markup = lateInPlace(html)
    .split(/(?=<div hidden id="S:[\da-f]+">|<title>|<script>\$R[BCS]|<\/body>)/)
    .sort();

  return { chunks: [...chunks].sort(), markup };
}

export function flightRows(data: string) {
  const rows = new Map<string, string[]>();
  const streams = new Map<string, string>();
  const bytes = Buffer.from(data).toString("latin1");
  const frame = /([\da-f]*):(?:([To])([\da-f]+),|([^\n]*)\n)/y;

  while (frame.lastIndex < bytes.length) {
    const match = requireValue(frame.exec(bytes), "Flight row");
    const id = requireValue(match[1], "row ID");
    const group = rows.get(id) ?? [];
    rows.set(id, group);

    if (match[2]) {
      const end =
        frame.lastIndex +
        Number.parseInt(requireValue(match[3], "byte count"), 16);

      if (end > bytes.length) {
        throw new Error("Incomplete Flight row");
      }

      const chunk = bytes.slice(frame.lastIndex, end);
      frame.lastIndex = end;

      if (match[2] === "o") {
        streams.set(id, (streams.get(id) ?? "") + chunk);
      } else {
        group.push(
          `T${JSON.stringify(Buffer.from(chunk, "latin1").toString())}`,
        );
      }
    } else {
      const line = Buffer.from(
        requireValue(match[4], "row data"),
        "latin1",
      ).toString();

      const tag = /^(?:HL|[A-Z])/.exec(line)?.[0] ?? "";
      const value = line.slice(tag.length);
      group.push(value ? tag + JSON.stringify(JSON.parse(value)) : tag);
    }
  }

  const root = rows.get("0")?.[0] ?? "";
  const size = /"a":"\$@([\da-f]+)"/.exec(root)?.[1];

  if (
    size &&
    rows.get(size)?.length === 1 &&
    /^\[\d+\]$/.test(rows.get(size)?.[0] ?? "")
  ) {
    rows.set(size, ["[byte offset]"]);
  }

  const metadata =
    /"name":"Next.Metadata","children":"\$L[\da-f]+"}\]}\],"\$L([\da-f]+)"/.exec(
      root,
    )?.[1];

  if (
    metadata &&
    (rows.get(metadata)?.join("") === "null" || !rows.has(metadata))
  ) {
    rows.delete(metadata);
    rows.set("0", [root.replace(`"$L${metadata}"`, "null")]);
  }

  const order = new Set(["0", ""]);
  const labels = new Map([["0", 0]]);

  function reference(_text: string, prefix: string, id: string) {
    if (!labels.has(id)) {
      labels.set(id, labels.size);
      order.add(id);
    }

    return prefix + labels.get(id);
  }

  const result: string[] = [];

  function collect() {
    for (const id of order) {
      const group = rows.get(id);

      if (!group) {
        continue;
      }

      rows.delete(id);
      const stream = streams.get(id);
      const nested = stream && Buffer.from(stream, "latin1").toString();

      const values = group.map((line) =>
        line.startsWith("T")
          ? line
          : line
              .replaceAll(
                /\["\$","\$[\da-f]+",null,\{"name":"Next\.MetadataOutlet","children":("\$@[\da-f]+")\}\]/g,
                "$1",
              )
              .replaceAll(/("\$","\$L[\da-f]+",")[\w-]{21}([vm]")/g, "$1$2")
              .replaceAll(/("\$[L@Q]?)([\da-f]+)(?=[:"])/g, reference),
      );

      result.push(
        JSON.stringify([
          labels.get(id),
          values,
          nested?.startsWith("~") ? flightRows(nested.slice(1)) : nested,
        ]),
      );
    }
  }

  collect();

  for (const id of rows.keys()) {
    order.add(id);
  }

  collect();

  return result.join("\n");
}

function flightContent(world: Visitors, site: Site, data: string) {
  const decoded = flightRows(data);
  scan(world, site, decoded, "decoded Server Components");

  const fields = [
    site.title,
    site.summary,
    site.menu,
    site.src,
    "og:description",
    "twitter:title",
    "canonical",
    "robots",
  ];

  expect(fields.filter((text) => !decoded.includes(text))).toEqual([]);

  return digest(decoded);
}

export async function documentAnswer(
  world: Visitors,
  site: Site,
  headers: Headers,
  cold?: boolean,
) {
  const before = cold === undefined ? undefined : await databaseReads(world.db);
  const answer = await rawGet(site.host, "/about", headers);
  const response = check(world, site, answer, "HTML");
  expect(response.status).toBe(200);

  if (before) {
    const after = await databaseReads(world.db);
    expect(
      after.read_public_release - before.read_public_release,
      "body reads",
    ).toBe(cold ? 1 : 0);
    expect(
      after.admit_public_request - before.admit_public_request,
      "admissions",
    ).toBe(cold ? 2 : 1);
  }

  const flight = [
    ...answer.body.matchAll(
      /self\.__next_f\.push\(\[1,("(?:[^"\\]|\\.)*")\]\)/g,
    ),
  ]
    .map((match) =>
      z.string().parse(JSON.parse(requireValue(match[1], "inline flight"))),
    )
    .join("");

  scan(world, site, flight, "inline Server Components");
  const html = stableMarkup(answer.body);

  const article = requireValue(
    /<article\b[\s\S]*?<\/article>/.exec(html)?.[0],
    "article",
  );

  const menu = requireValue(/<nav\b[\s\S]*?<\/nav>/.exec(html)?.[0], "menu");

  const metadata = [
    ...html.matchAll(
      /<title>[^<]*<\/title>|<meta\b[^>]*>|<link rel="canonical"[^>]*>/g,
    ),
  ]
    .map((match) => match[0])
    .sort();

  expect(article).toContain(site.title);
  expect(article).toContain(site.src);
  expect(article).toContain(`${site.marker} works with local churches.`);
  expect(menu).toContain(site.menu);
  expect(metadata).toContain(
    `<meta name="description" content="${site.summary}"/>`,
  );
  expect(metadata).toContain(
    `<link rel="canonical" href="${releaseOrigin(site.host).replace("http:", "https:")}/about"/>`,
  );
  expect(metadata).toContain('<meta name="robots" content="index, follow"/>');

  const { chunks, markup } = documentMarkup(answer.body);

  return {
    response,
    chunks,
    markup: digest(JSON.stringify(markup)),
    article: digest(article),
    menu: digest(menu),
    metadata,
    flight: flightContent(world, site, flight),
  };
}

export async function components(
  world: Visitors,
  site: Site,
  headers: Headers,
) {
  const flight = await rawGet(site.host, "/about?_rsc=", {
    ...headers,
    RSC: "1",
  });

  const response = check(world, site, flight, "Server Components");
  expect(response.status).toBe(200);
  expect(response.type).toContain("text/x-component");

  const prefetchKey = await computeCacheBustingSearchParam(
    "1",
    undefined,
    undefined,
    undefined,
  );

  const prefetch = await rawGet(site.host, `/about?_rsc=${prefetchKey}`, {
    ...headers,
    RSC: "1",
    "Next-Router-Prefetch": "1",
  });

  const prefetched = check(world, site, prefetch, "prefetch");
  expect([200, 404]).toContain(prefetched.status);
  const content = flightContent(world, site, flight.body);

  if (prefetched.status === 200) {
    expect(flightContent(world, site, prefetch.body)).toBe(content);
  } else {
    expect(prefetch.body).toBe("");
  }

  return { response, prefetched, content };
}

export async function otherAnswers(
  world: Visitors,
  site: Site,
  headers: Headers,
) {
  const image = await rawGetBytes(site.host, site.src, headers);
  const picture = check(world, site, image, "picture");
  expect(picture.status).toBe(200);
  expect(picture.cache).toBe("private, no-cache");
  expect(digest(image.body)).toBe(site.imageHash);
  scan(
    world,
    site,
    JSON.stringify(await sharp(image.body).metadata()),
    "picture metadata",
  );

  const validator = {
    ...headers,
    "If-None-Match": requireValue(picture.etag, "image validator"),
  };

  const validated = check(
    world,
    site,
    await rawGet(site.host, site.src, validator),
    "validated image",
  );

  expect(validated.status).toBe(304);
  const other = site === world.a ? world.b : world.a;

  const refused = check(
    world,
    other,
    await rawGet(other.host, site.src, validator),
    "other site image",
  );

  expect(refused.status).toBe(404);
  const missing = await rawGet(site.host, "/unpublished", headers);
  const error = check(world, site, missing, "error page");
  expect(error.status).toBe(404);
  expect(error.robots).toBe("noindex");
  expect(error.cache).toBe("no-store");

  return {
    picture,
    validated,
    refused,
    error,
    flight: await components(world, site, headers),
  };
}

export function renderedRegions(sent = "") {
  const view = document.defaultView;

  if (!view) {
    throw new TypeError("Missing document window");
  }

  const metadata = 'title, meta, link[rel="canonical"]';
  const inline = "script:not([src]):not([type])";
  const served = new view.DOMParser().parseFromString(sent, "text/html").body;

  const servedScripts = [...served.querySelectorAll(inline)].map(
    (script) => script.textContent,
  );

  return [document.head, document.body].map((node) => {
    const copy = node.cloneNode(true);

    if (!(copy instanceof view.HTMLElement)) {
      throw new TypeError("Missing page region");
    }

    if (copy instanceof view.HTMLBodyElement) {
      for (const moved of copy.querySelectorAll(metadata)) {
        moved.remove();
      }

      for (const script of copy.querySelectorAll(inline)) {
        const place = servedScripts.indexOf(script.textContent);

        if (place !== -1) {
          servedScripts.splice(place, 1);
          script.remove();
        }
      }
    }

    if (copy instanceof view.HTMLHeadElement) {
      const streamed = [...document.body.querySelectorAll(metadata)].map(
        (entry) => entry.cloneNode(true),
      );

      const icon = copy.querySelector('link[rel="icon"]');

      if (icon) {
        icon.before(...streamed);
      } else {
        copy.append(...streamed);
      }

      copy.append(...copy.querySelectorAll('link[rel="preload"][as="font"]'));
    }

    for (const element of [copy, ...copy.querySelectorAll("*")]) {
      if (
        element.matches('button[data-slot="sheet-trigger"]') &&
        /^base-ui-_[Rr]_[\da-z]+_$/.test(element.id)
      ) {
        element.id = "base-ui-trigger";
      }

      const attributes = [...element.attributes].sort((a, b) =>
        a.name.localeCompare(b.name),
      );

      for (const attr of attributes) {
        element.removeAttributeNode(attr);
        element.setAttributeNode(attr);
      }

      if (
        element instanceof view.HTMLElement &&
        element.hasAttribute("style")
      ) {
        element.setAttribute("style", element.style.cssText);
      }
    }

    return copy.outerHTML;
  });
}

export function renderedMarkup(regions: string[]) {
  const chunks = new Set<string>();

  const markup = regions.map((region) =>
    stableMarkup(region, chunks)
      .replaceAll(/<!--\/?[$&]-->/g, "")
      .replaceAll("><", ">\n<"),
  );

  return { chunks: [...chunks].sort(), markup };
}

async function readAboutPage(page: Page, world: Visitors, site: Site) {
  const response = requireValue(
    await page.goto(`${releaseOrigin(site.host)}/about`),
    "page answer",
  );

  expect(response.status()).toBe(200);
  await expect(page.getByRole("heading", { name: site.title })).toBeVisible();
  const current = page.getByRole("link", { name: site.menu });
  await expect(current).toBeVisible();
  await expect(current).toHaveAttribute("aria-current", "page");
  await expect(
    page.getByRole("img", { name: `${site.marker} team` }),
  ).toHaveAttribute("src", site.src);
  const portal = page.getByRole("link", { name: "Donor Portal", exact: true });
  await expect(portal).toBeVisible();

  const privacy = page
    .getByRole("contentinfo")
    .getByRole("link", { name: "Privacy Policy", exact: true });

  await waitForHydratedControl(privacy);
  await expect(page.locator('body > div[hidden][id^="S:"]')).toHaveCount(0);
  scan(world, site, await page.content(), "browser document");

  return renderedMarkup(
    await page.evaluate(renderedRegions, await response.text()),
  );
}

export async function renderedPage(page: Page, world: Visitors, site: Site) {
  const footer = /\/(?:privacy|terms|cookies)\/?(?:\?|$)/;
  const snapshot: PromiseWithResolvers<void> = Promise.withResolvers();

  const deferFooterPrefetch = async (route: Route) => {
    if (route.request().headers()["next-router-prefetch"]) {
      await snapshot.promise;
    }

    await route.fallback();
  };

  await page.route(footer, deferFooterPrefetch);

  try {
    return await readAboutPage(page, world, site);
  } finally {
    snapshot.resolve();
    await page.unroute(footer, deferFooterPrefetch);
  }
}
