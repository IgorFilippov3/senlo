import type { EmailDesignDocument } from "./emailDesign";

export type EmailTemplateStatus = "draft" | "published";

export interface EmailTemplate {
  id: number;
  projectId: number;
  name: string;
  subject: string;
  /** Hidden preview text shown by inboxes next to the subject line. */
  preheader: string | null;
  html: string;
  designJson: EmailDesignDocument | null;
  createdAt: Date;
  updatedAt: Date;
  status: EmailTemplateStatus;
  locale: string;
}

/** A saved template as the app shows it outside its editor (`TemplateService.preview`). */
export interface TemplatePreview {
  name: string;
  subject: string;
  /** Merge tags are left in the text, so it is clear what gets filled in. */
  html: string;
  /** Nothing has been added to the design yet. */
  isEmpty: boolean;
  /** The design has conditional or repeated parts: the HTML has every one of them, once. */
  hasConditions: boolean;
}

export interface CreateEmailTemplateInput {
  projectId: number;
  name: string;
  subject: string;
  preheader?: string | null;
  html: string;
  designJson: EmailDesignDocument | null;
  locale?: string;
}

export interface UpdateEmailTemplateInput {
  id: number;
  name?: string;
  subject?: string;
  preheader?: string | null;
  html?: string;
  designJson?: EmailDesignDocument | null;
  status?: EmailTemplateStatus;
  locale?: string;
}

/**
 * Where a template version came from: the editor, API v1, the MCP server
 * (API v1 with a `Senlo-Client: mcp/...` label), or `baseline`: the content
 * a template already had when versions began, kept on its first save.
 */
export const TEMPLATE_VERSION_SOURCES = ["editor", "api", "mcp", "baseline"] as const;
export type TemplateVersionSource = (typeof TEMPLATE_VERSION_SOURCES)[number];

/** Who saved a version; null when not known (a baseline, a deleted user or key). */
export type TemplateVersionAuthor =
  | { kind: "user"; userId: string; name: string | null; email: string }
  | { kind: "apiKey"; apiKeyId: number; name: string; prefix: string }
  | null;

/** A version in the history list: everything but the design. */
export interface EmailTemplateVersionSummary {
  id: number;
  templateId: number;
  /** 1, 2, 3 … per template. */
  version: number;
  subject: string;
  preheader: string | null;
  source: TemplateVersionSource;
  author: TemplateVersionAuthor;
  /**
   * `html` for a version of an HTML template (its code, IHO-7), `design` for
   * a designed one. A template an agent rebuilt from code has both kinds;
   * each editor restores only its own.
   */
  format: TemplateVersionFormat;
  createdAt: Date;
}

export type TemplateVersionFormat = "design" | "html";

/** One saved state of a template's content, as it can be restored. */
export interface EmailTemplateVersion extends EmailTemplateVersionSummary {
  design: EmailDesignDocument;
  /** The code of an HTML template's version (IHO-7), `design` then empty; null for a designed template. */
  html: string | null;
}

export interface NewEmailTemplateVersion {
  templateId: number;
  design: EmailDesignDocument;
  /** An HTML template's code; unset or null for a designed template. */
  html?: string | null;
  subject: string;
  preheader: string | null;
  source: TemplateVersionSource;
  createdByUserId?: string | null;
  createdByApiKeyId?: number | null;
}

/** The largest HTML template Senlo saves (HTML editor, API v1); an imported email is far smaller. */
export const MAX_HTML_TEMPLATE_LENGTH = 1_000_000;

/**
 * An HTML template: its content is the stored `html`, written as code, with
 * no design behind it. Imported templates are stored this way (IHO-7): the
 * visual editor cannot open them, and the send path uses the HTML as is.
 */
export function isHtmlTemplate(template: Pick<EmailTemplate, "designJson">): boolean {
  return template.designJson === null;
}
