import { formPreview, MISSING_FORM } from "@asym/lib/cms/public-form";
import { idOf } from "../tenancy/reference-id";
import { withAppBasePath } from "@asym/database/app-base-path";
import { resolvePublicCmsCtaHref } from "@asym/lib/cms/public-page";

import {
  isBoolean,
  isJsonBodyArray,
  isJsonBodyRecord,
  isNumber,
  isString,
} from "../../../lib/value-guards";

import { calendarDay } from "../page-family";
import { proseProblem } from "../page-prose";
import { projectCards, repeaterProblem } from "../page-repeaters";
import { sectionProblem, unsupportedSection } from "../section-rules";
import type { JsonBodyObject, JsonBodyValue } from "../../../lib/value-guards";
import type { PublicCmsPage } from "@asym/lib/cms/public-page";

const HEX_UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type WebStudioPreviewDocument = Pick<PublicCmsPage, "content"> & {
  articleDate?: JsonBodyValue;
  tenant?: JsonBodyValue;
  site?: JsonBodyValue | { readonly id: string };
  family?: JsonBodyValue;
  fundId?: JsonBodyValue;
  id?: JsonBodyValue;
  layout?: JsonBodyValue | readonly object[];
  missionaryId?: JsonBodyValue;
  slug?: JsonBodyValue;
  summary?: JsonBodyValue;
  title?: JsonBodyValue;
  legacyContentFallback?: JsonBodyValue;
  updatedAt?: JsonBodyValue;
};

type SerializedPublicMedia = {
  id: string | null;
  alt: string | null;
  url: string | null;
  thumbnailURL: string | null;
  cardURL: string | null;
  width: number | null;
  height: number | null;
  mimeType: string | null;
};

type PublicPageContext = {
  tenant: JsonBodyValue;
  site: string | null;
  pageType: string | null;
  missionaryId: string | null;
  fundId: string | null;
};

function resolveCtaPageType(family: JsonBodyValue): string | null {
  const familyKey = isString(family) ? family : "";

  switch (familyKey) {
    case "article": {
      return "article";
    }

    case "standard": {
      return "standard";
    }

    case "missionary": {
      return "missionary_giving";
    }

    case "project": {
      return "project";
    }

    default: {
      return null;
    }
  }
}

function readOptionalString(value: JsonBodyValue) {
  return isString(value) ? value : null;
}

function readRequiredString(value: JsonBodyValue) {
  return isString(value) ? value : "";
}

function readBlockBase(block: JsonBodyObject) {
  return {
    id: readOptionalString(block.id),
    blockName: readOptionalString(block.blockName),
    blockType: readOptionalString(block.blockType),
  };
}

function serializeQuestionAnswer(value: JsonBodyValue) {
  if (!isJsonBodyRecord(value)) {
    return null;
  }

  return {
    id: readOptionalString(value.id),
    question: readRequiredString(value.question),
    answer: readRequiredString(value.answer),
  };
}

function serializeStat(value: JsonBodyValue) {
  if (!isJsonBodyRecord(value)) {
    return null;
  }

  return {
    id: readOptionalString(value.id),
    value: readRequiredString(value.value),
    label: readRequiredString(value.label),
    description: readOptionalString(value.description),
  };
}

function mediaRoute(id: JsonBodyValue, variant?: "w320") {
  if (!isString(id) || !HEX_UUID.test(id)) {
    return null;
  }

  const path = `/api/media/${id.toLowerCase()}`;

  return withAppBasePath(variant ? `${path}?variant=${variant}` : path);
}

function serializePublicMedia(value: JsonBodyValue) {
  if (
    isString(value) ||
    isNumber(value) ||
    value === null ||
    value === undefined
  ) {
    return value ?? null;
  }

  if (!isJsonBodyRecord(value)) {
    return null;
  }

  const serialized: SerializedPublicMedia = {
    id: isString(value.id) || isNumber(value.id) ? String(value.id) : null,
    alt: readOptionalString(value.alt),
    url: mediaRoute(value.id),
    thumbnailURL: mediaRoute(value.id, "w320"),
    cardURL: mediaRoute(value.id),
    width: null,
    height: null,
    mimeType: null,
  };

  return serialized;
}

function serializePublicBlock(
  value: JsonBodyValue,
  pageContext: PublicPageContext,
  index: number,
) {
  if (!isJsonBodyRecord(value)) {
    return { blockType: null, previewProblem: unsupportedSection("") };
  }

  const base = readBlockBase(value);
  const blockType = readRequiredString(value.blockType);

  const problem =
    sectionProblem(value, index) ??
    repeaterProblem(
      value,
      value.schemaVersion === undefined ? value : undefined,
    )?.message;

  if (problem) {
    return { ...base, previewProblem: problem };
  }

  switch (blockType) {
    case "form": {
      const { form } = value;

      if (
        isJsonBodyRecord(form) &&
        isString(pageContext.tenant) &&
        form.tenant === pageContext.tenant &&
        pageContext.site &&
        idOf(form.site) === pageContext.site &&
        form.locale === "en"
      ) {
        const checked = formPreview.safeParse(form);

        if (checked.success) {
          return { ...base, ...checked.data };
        }
      }

      return { ...base, previewProblem: MISSING_FORM };
    }

    case "hero": {
      const primaryCtaLabel = readOptionalString(value.primaryCtaLabel);

      return {
        ...base,
        eyebrow: readOptionalString(value.eyebrow),
        headline: readRequiredString(value.headline),
        subheading: readOptionalString(value.subheading),
        backgroundImage: serializePublicMedia(value.backgroundImage),
        primaryCtaLabel,
        primaryCtaHref: resolvePublicCmsCtaHref({
          label: primaryCtaLabel,
          rawHref: value.primaryCtaHref,
          ...pageContext,
        }),
      };
    }

    case "call-to-action": {
      const buttonLabel = readOptionalString(value.buttonLabel);

      return {
        ...base,
        headline: readRequiredString(value.headline),
        copy: readOptionalString(value.copy),
        buttonLabel,
        buttonHref: resolvePublicCmsCtaHref({
          label: buttonLabel,
          rawHref: value.buttonHref,
          ...pageContext,
        }),
        openInNewTab: isBoolean(value.openInNewTab)
          ? value.openInNewTab
          : false,
      };
    }

    case "rich-text": {
      const previewProblem = proseProblem(value.body);

      if (previewProblem) {
        return { ...base, previewProblem };
      }

      return {
        ...base,
        heading: readOptionalString(value.heading),
        body: value.body,
      };
    }

    case "gallery": {
      return {
        ...base,
        images: isJsonBodyArray(value.images)
          ? value.images.map((row) =>
              isJsonBodyRecord(row) ? serializePublicMedia(row.media) : null,
            )
          : [],
      };
    }

    case "media-feature": {
      return {
        ...base,
        title: readOptionalString(value.title),
        body: readOptionalString(value.body),
        media: serializePublicMedia(value.media),
        mediaCaption: readOptionalString(value.mediaCaption),
      };
    }

    case "cards": {
      return { ...base, ...projectCards(value, pageContext) };
    }

    case "faq": {
      return {
        schemaVersion: 1,
        ...base,
        heading: readOptionalString(value.heading),
        items: isJsonBodyArray(value.items)
          ? value.items.flatMap((item) => {
              const serialized = serializeQuestionAnswer(item);

              return serialized ? [serialized] : [];
            })
          : [],
      };
    }

    case "impact-stats": {
      return {
        schemaVersion: 1,
        ...base,
        heading: readOptionalString(value.heading),
        items: isJsonBodyArray(value.items)
          ? value.items.flatMap((item) => {
              const serialized = serializeStat(item);

              return serialized ? [serialized] : [];
            })
          : [],
      };
    }

    case "testimonial": {
      return {
        ...base,
        quote: readRequiredString(value.quote),
        attribution: readOptionalString(value.attribution),
      };
    }

    default: {
      return { ...base, previewProblem: unsupportedSection(blockType) };
    }
  }
}

function serializePublicLayout(
  value: WebStudioPreviewDocument["layout"],
  pageContext: PublicPageContext,
) {
  if (!isJsonBodyArray(value)) {
    return value;
  }

  return value.map((block, index) =>
    serializePublicBlock(block, pageContext, index),
  );
}

export function serializePublishedPageLike(
  doc: WebStudioPreviewDocument | JsonBodyObject,
): PublicCmsPage & { layout: ReturnType<typeof serializePublicLayout> } {
  const pageType = resolveCtaPageType(doc.family);
  const missionaryId = isString(doc.missionaryId) ? doc.missionaryId : null;
  const fundId = isString(doc.fundId) ? doc.fundId : null;

  let id = "";

  if (isString(doc.id) || isNumber(doc.id)) {
    id = String(doc.id);
  } else if (doc.id === null) {
    id = "null";
  } else if (doc.id === undefined) {
    id = "undefined";
  }

  return {
    id,
    articleDate:
      pageType === "article"
        ? calendarDay.safeParse(doc.articleDate).data
        : undefined,
    title: isString(doc.title) ? doc.title : "",
    slug: isString(doc.slug) ? doc.slug : "",
    summary: isString(doc.summary) ? doc.summary : null,
    content: doc.content,
    layout: serializePublicLayout(doc.layout, {
      site: idOf(doc.site),
      tenant: doc.tenant,
      pageType,
      missionaryId,
      fundId,
    }),
    pageType,
    missionaryId,
    fundId,
    legacyContentFallback: isBoolean(doc.legacyContentFallback)
      ? doc.legacyContentFallback
      : null,
    updatedAt: isString(doc.updatedAt) ? doc.updatedAt : undefined,
  };
}
