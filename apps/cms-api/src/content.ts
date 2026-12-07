import * as prismic from "@prismicio/client";
import type { ContentRelationshipField, RichTextField } from "@prismicio/client";
import type { BookReviewsSlice, ContentPageDocumentDataBodySlice } from "../../../prismicio-types";
import { createPrismicClient, type PreviewContext } from "./prismic";

type DocumentType = "issue_page" | "article_page" | "content_page";
type AnyDocument = {
  id: string;
  uid: string;
  type: DocumentType;
  tags: string[];
  first_publication_date?: string;
  data: Record<string, any>;
};

export type JournalSummary = {
  id: string;
  uid: string;
  type: DocumentType;
  title: string;
  subtitle: string;
  issueNumber: number | null;
  publicationDate: string;
  href: string;
  thumbnail: ImageView | null;
};

export type ImageView = {
  url: string;
  alt: string;
  dimensions?: { width: number; height: number };
};

export type MetadataView = {
  title: string;
  description: string;
  canonicalPath: string;
  type: "website" | "article";
  image: ImageView | null;
};

export function formatIssueTag(issueNumber: number | null | undefined): string | null {
  if (typeof issueNumber !== "number" || !Number.isFinite(issueNumber)) return null;
  return `issue-${String(issueNumber).padStart(2, "0")}`;
}

function asPlainText(value: unknown): string {
  if (typeof value === "string") return value.trim();
  if (Array.isArray(value)) return prismic.asText(value as RichTextField).trim();
  return "";
}

export function stripLegacyHtml(value: string): string {
  return value
    .replace(/<[^>]*>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, "\"")
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">");
}

function cleanText(value: unknown): string {
  return stripLegacyHtml(asPlainText(value)).replace(/\s+/g, " ").trim();
}

function publicationDate(value: unknown): string {
  if (typeof value !== "string" || !value) return "";
  return new Intl.DateTimeFormat("en-US", { month: "long", year: "numeric" }).format(new Date(`${value}T00:00:00`));
}

const issueListingDateFormatter = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

function filterListedIssues(issues: AnyDocument[], context: PreviewContext, currentIssueUid?: string): AnyDocument[] {
  if (context.ref) return issues;

  const parts = issueListingDateFormatter.formatToParts(new Date());
  const { year, month, day } = Object.fromEntries(parts.map(({ type, value }) => [type, value]));
  const today = `${year}-${month}-${day}`;
  return issues.filter((issue) => {
    const listingDate = issue.data.list_on_site_from;
    return issue.uid === currentIssueUid || !listingDate || listingDate <= today;
  });
}

function issueNumberFromTags(tags: string[]): number | null {
  const tag = tags.find((entry) => /^issue-\d+$/i.test(entry));
  if (!tag) return null;
  const parsed = Number(tag.replace(/^issue-/i, ""));
  return Number.isFinite(parsed) ? parsed : null;
}

export function getHref(type: DocumentType, uid: string): string {
  if (type === "issue_page") return `/issues/${uid}`;
  if (type === "article_page") return `/articles/${uid}`;
  return `/${uid}`;
}

function imageView(image: any, fallbackAlt: string): ImageView | null {
  const url = prismic.isFilled.image(image) ? prismic.asImageSrc(image) : null;
  if (!url) return null;
  return {
    url,
    alt: cleanText(image.alt || fallbackAlt || "Dancer Citizen image"),
    dimensions: image.dimensions,
  };
}

function documentTitle(document: AnyDocument): string {
  return cleanText(document.data.tile_title) ||
    cleanText(document.data.hero_title) ||
    cleanText(document.data.title) ||
    document.uid;
}

function documentSubtitle(document: AnyDocument): string {
  return cleanText(document.data.hero_subtitle) ||
    cleanText(document.data.tile_summary) ||
    cleanText(document.data.meta_description);
}

export function getSummary(document: AnyDocument): JournalSummary {
  const title = documentTitle(document);
  const issueNumber = document.type === "issue_page"
    ? Number(document.data.issue_number ?? null)
    : issueNumberFromTags(document.tags);

  return {
    id: document.id,
    uid: document.uid,
    type: document.type,
    title,
    subtitle: documentSubtitle(document),
    issueNumber: Number.isFinite(issueNumber) ? issueNumber : null,
    publicationDate: document.type === "issue_page" ? publicationDate(document.data.publication_date) : "",
    href: getHref(document.type, document.uid),
    thumbnail: imageView(document.data.tile_thumbnail, title) || imageView(document.data.hero_image, title),
  };
}

function displayIssueBody(issue: AnyDocument) {
  return (issue.data.body ?? []).filter((slice: any) => slice.slice_type !== "LinkedTiles");
}

export function linkedTableOfContentsIDs(issue: AnyDocument): string[] {
  const seen = new Set<string>();
  return (issue.data.body ?? []).flatMap((slice: any) => {
    if (slice.slice_type !== "LinkedTiles") return [];
    return (slice.items ?? []).flatMap((item: any) => {
      const link = item.link;
      if (link?.link_type !== "Document" || link.isBroken || !link.id || seen.has(link.id)) return [];
      seen.add(link.id);
      return link.id;
    });
  });
}

async function getIssueChildren(client: ReturnType<typeof createPrismicClient>, issue: AnyDocument): Promise<AnyDocument[]> {
  const ids = linkedTableOfContentsIDs(issue);
  if (ids.length > 0) {
    const docs = await client.getAllByIDs(ids) as unknown as AnyDocument[];
    const byID = new Map(docs.map((doc) => [doc.id, doc]));
    return ids.flatMap((id) => byID.get(id) ?? []);
  }

  const tag = formatIssueTag(Number(issue.data.issue_number ?? null));
  if (!tag) return [];

  return await client.getAllBySomeTags([tag], {
    orderings: [{ field: "document.first_publication_date", direction: "asc" }],
    filters: [prismic.filter.not("document.type", "issue_page")],
  }) as unknown as AnyDocument[];
}

function linkedSupportDonationBody(): RichTextField {
  return [{ type: "paragraph", text: "Donate", spans: [{ type: "hyperlink", start: 0, end: 6, data: { link_type: "Web", target: "_blank", url: "https://www.paypal.com/cgi-bin/webscr?cmd=_s-xclick&hosted_button_id=UUTLCCFNSRGWC" } }] }] as RichTextField;
}

function linkPlainUrlNodes(field: RichTextField | undefined): RichTextField | undefined {
  return field?.map((node: any) => {
    if (typeof node.text !== "string" || node.spans?.length) return node;

    const match = node.text.match(/^(.+?)\s*\((https?:\/\/[^)]+)\)\s*$/);
    if (!match) return node;

    const label = match[1].trim();
    return {
      ...node,
      text: label,
      spans: [{
        type: "hyperlink",
        start: 0,
        end: label.length,
        data: { link_type: "Web", url: match[2] },
      }],
    };
  }) as RichTextField | undefined;
}

function linkPlainUrlsInBody(body: any[]) {
  return body.map((slice: any) => {
    if (slice.slice_type !== "RichTextSection") return slice;
    return {
      ...slice,
      primary: {
        ...slice.primary,
        body: linkPlainUrlNodes(slice.primary?.body) ?? slice.primary?.body,
      },
    };
  });
}

function nameForBiographyItem(item: any) {
  return cleanText(item.name || item.title || item.contributor_name).toLowerCase();
}

function normalizeEditorsStaffPage(page: AnyDocument): AnyDocument {
  return {
    ...page,
    data: {
      ...page.data,
      body: (page.data.body ?? []).map((slice: any) => {
        if (slice.slice_type !== "BiographyList" || !slice.items) return slice;
        return {
          ...slice,
          items: slice.items.map((item: any) => nameForBiographyItem(item).startsWith("jane alexandre")
            ? { ...item, inMemoriam: true }
            : item),
        };
      }),
    },
  };
}

export function normalizeContentPage(page: AnyDocument): AnyDocument {
  if (page.uid === "support-us") {
    return {
      ...page,
      data: {
        ...page.data,
        body: (page.data.body ?? []).map((slice: any) => {
          if (slice.slice_type !== "RichTextSection") return slice;
          return {
            ...slice,
            primary: {
              ...slice.primary,
              body: (slice.primary.body ?? []).map((node: any) => node.text?.startsWith("Donate (https://www.paypal.com/") ? linkedSupportDonationBody()[0] : node),
            },
          };
        }),
      },
    };
  }

  if (page.uid === "editors-staff") {
    return normalizeEditorsStaffPage(page);
  }

  return { ...page, data: { ...page.data, body: linkPlainUrlsInBody(page.data.body ?? []) } };
}

function linkedUID(link: ContentRelationshipField | undefined, type: DocumentType): string | null {
  return link?.link_type === "Document" && "uid" in link && link.uid && !link.isBroken && link.type === type
    ? link.uid
    : null;
}

function bookReviewCards(slice: BookReviewsSlice) {
  return (slice.items ?? []).flatMap((item) => {
    const uid = linkedUID(item.link, "article_page");
    const title = cleanText(item.title);
    if (!title || !uid) return [];

    return [{
      title,
      href: getHref("article_page", uid),
      bookAuthor: cleanText(item.book_author),
      reviewer: cleanText(item.reviewer),
      summary: cleanText(item.summary),
      cover: imageView(item.image, `${title} cover`),
    }];
  });
}

async function getReviewListing(client: ReturnType<typeof createPrismicClient>, link: ContentRelationshipField | undefined) {
  const uid = linkedUID(link, "content_page");
  if (!uid) return null;

  const page = await client.getByUID("content_page", uid).catch(() => null) as unknown as AnyDocument | null;
  const hasReviewCards = page?.data.body?.some((slice: ContentPageDocumentDataBodySlice) =>
    slice.slice_type === "BookReviews" && slice.primary?.hide !== true && bookReviewCards(slice).length > 0,
  );
  if (!page || !hasReviewCards) return null;

  const { title, href } = getSummary(page);
  return { title, href };
}

function articleImage(article: AnyDocument): ImageView | null {
  const title = cleanText(article.data.meta_title) || documentTitle(article);
  const bodyImage = (article.data.body ?? []).find((slice: any) => slice.slice_type === "Image" && prismic.isFilled.image(slice.primary?.image))?.primary?.image;
  return imageView(article.data.hero_image, title) || imageView(article.data.tile_thumbnail, title) || imageView(bodyImage, title);
}

// @spec ISSUE-002
export async function getHome(context: PreviewContext = {}) {
  const client = createPrismicClient(context);
  const issues = await client.getAllByType("issue_page", { orderings: [{ field: "my.issue_page.issue_number", direction: "desc" }] }) as unknown as AnyDocument[];
  const summaries = filterListedIssues(issues, context).map(getSummary);
  return { issues: summaries, latestIssue: summaries[0] ?? null };
}

// @spec ISSUE-002
export async function getIssue(uid: string, context: PreviewContext = {}) {
  const client = createPrismicClient(context);
  const issue = await client.getByUID("issue_page", uid) as unknown as AnyDocument;
  const allIssues = await client.getAllByType("issue_page", { orderings: [{ field: "my.issue_page.issue_number", direction: "asc" }] }) as unknown as AnyDocument[];
  const navigationIssues = filterListedIssues(allIssues, context, issue.uid);
  const issueIndex = navigationIssues.findIndex((entry) => entry.uid === issue.uid);
  const children = await getIssueChildren(client, issue);
  return {
    issue: { ...issue, data: { ...issue.data, body: displayIssueBody(issue) } },
    summary: getSummary(issue),
    tableOfContents: children.map((child) => ({ ...getSummary(child), subtitle: cleanText(child.data.hero_subtitle) })),
    previousIssue: issueIndex > 0 ? getSummary(navigationIssues[issueIndex - 1]) : null,
    nextIssue: issueIndex >= 0 && navigationIssues[issueIndex + 1] ? getSummary(navigationIssues[issueIndex + 1]) : null,
  };
}

// @spec BOOK-002
export async function getArticle(uid: string, context: PreviewContext = {}) {
  const client = createPrismicClient(context);
  const article = await client.getByUID("article_page", uid) as unknown as AnyDocument;
  const issueLink = article.data.issue;
  const [issue, reviewListing] = await Promise.all([
    issueLink?.link_type === "Document" && !issueLink.isBroken && issueLink.uid
      ? client.getByUID("issue_page", issueLink.uid).catch(() => null) as Promise<AnyDocument | null>
      : null,
    getReviewListing(client, article.data.parent_section),
  ]);
  const toc = issue ? (await getIssueChildren(client, issue)).map(getSummary) : [];
  const articleIndex = toc.findIndex((entry) => entry.uid === article.uid);
  return {
    article,
    summary: getSummary(article),
    issue: issue ? getSummary(issue) : null,
    reviewListing,
    previousArticle: articleIndex > 0 ? toc[articleIndex - 1] : null,
    nextArticle: articleIndex >= 0 ? toc[articleIndex + 1] ?? null : null,
  };
}

// @spec BOOK-001
export async function getPage(uid: string, context: PreviewContext = {}) {
  const client = createPrismicClient(context);
  const page = await client.getByUID("content_page", uid) as unknown as AnyDocument;
  const normalizedPage = normalizeContentPage(page);
  const body = (normalizedPage.data.body ?? []).map((slice: ContentPageDocumentDataBodySlice) => {
    if (slice.slice_type !== "BookReviews") return slice;
    return {
      ...slice,
      primary: { ...slice.primary, heading: cleanText(slice.primary?.heading) },
      items: bookReviewCards(slice),
    };
  });
  return {
    page: { ...normalizedPage, data: { ...normalizedPage.data, body } },
    summary: getSummary(normalizedPage),
    // @spec SUB-007
    submissionFormTitle: uid === "submissions"
      ? cleanText(normalizedPage.data.submission_form_title) || "Issue 22 Submission Form"
      : null,
  };
}

export async function getMetadataForPath(path: string, context: PreviewContext = {}): Promise<MetadataView> {
  const normalizedPath = path.split("?")[0].replace(/\/$/, "") || "/";
  if (normalizedPath === "/") {
    return { title: "The Dancer-Citizen", description: "An open-access, peer-reviewed dance journal.", canonicalPath: "/", type: "website", image: null };
  }
  const staticMetadata: Record<string, MetadataView> = {
    "/admin": {
      title: "Admin",
      description: "Administrative access for The Dancer-Citizen.",
      canonicalPath: "/admin",
      type: "website",
      image: null,
    },
    "/admin/submissions": {
      title: "Submission Admin",
      description: "Administrative submission review for The Dancer-Citizen.",
      canonicalPath: "/admin/submissions",
      type: "website",
      image: null,
    },
    "/in-the-moment": {
      title: "In the Moment",
      description: "Pending editorial content from The Dancer-Citizen.",
      canonicalPath: "/in-the-moment",
      type: "website",
      image: null,
    },
    "/submissions/thank-you": {
      title: "Thank You for Your Submission",
      description: "Thank you for submitting work to The Dancer-Citizen.",
      canonicalPath: "/submissions/thank-you",
      type: "website",
      image: null,
    },
  };
  if (staticMetadata[normalizedPath]) {
    return staticMetadata[normalizedPath];
  }
  const articleMatch = normalizedPath.match(/^\/articles\/([^/]+)$/);
  if (articleMatch) {
    const { article } = await getArticle(articleMatch[1], context);
    const title = cleanText(article.data.meta_title) || documentTitle(article);
    const description = cleanText(article.data.meta_description) || cleanText(article.data.hero_subtitle) || cleanText(article.data.tile_summary) || title;
    return { title, description, canonicalPath: normalizedPath, type: "article", image: articleImage(article) };
  }
  const issueMatch = normalizedPath.match(/^\/issues\/([^/]+)$/);
  if (issueMatch) {
    const { summary } = await getIssue(issueMatch[1], context);
    return { title: summary.title, description: summary.subtitle || "The Dancer-Citizen issue.", canonicalPath: normalizedPath, type: "website", image: summary.thumbnail };
  }
  const uid = normalizedPath.slice(1);
  const { summary } = await getPage(uid, context);
  return { title: summary.title, description: summary.subtitle || "The Dancer-Citizen.", canonicalPath: normalizedPath, type: "website", image: summary.thumbnail };
}
