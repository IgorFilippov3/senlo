// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * Typed errors shared by the services and every app built on them. An app
 * maps them to its own response shape (server action result, HTTP status) by
 * `code`, so a service never needs to know which transport called it.
 */

export type ErrorCode =
  | "VALIDATION_ERROR"
  | "NOT_FOUND"
  | "UNAUTHORIZED"
  | "FORBIDDEN"
  | "PERMISSION_REQUIRED"
  | "RECIPIENT_NOT_ALLOWED"
  | "IDEMPOTENCY_KEY_REUSED"
  | "IDEMPOTENCY_IN_PROGRESS"
  | "NOT_PUBLISHABLE"
  | "DUPLICATE_ENTRY"
  | "RATE_LIMITED"
  | "QUOTA_EXCEEDED"
  | "LIMIT_REACHED"
  | "SANDBOX_LIMIT_REACHED"
  | "EXTERNAL_SERVICE_ERROR"
  | "DATABASE_ERROR"
  | "UNKNOWN_ERROR";

const DEFAULT_STATUS: Record<ErrorCode, number> = {
  VALIDATION_ERROR: 400,
  UNAUTHORIZED: 401,
  FORBIDDEN: 403,
  PERMISSION_REQUIRED: 403,
  RECIPIENT_NOT_ALLOWED: 403,
  SANDBOX_LIMIT_REACHED: 403,
  IDEMPOTENCY_KEY_REUSED: 409,
  IDEMPOTENCY_IN_PROGRESS: 409,
  NOT_PUBLISHABLE: 409,
  NOT_FOUND: 404,
  DUPLICATE_ENTRY: 409,
  RATE_LIMITED: 429,
  LIMIT_REACHED: 409,
  QUOTA_EXCEEDED: 402,
  EXTERNAL_SERVICE_ERROR: 502,
  DATABASE_ERROR: 500,
  UNKNOWN_ERROR: 500,
};

export class AppError extends Error {
  public readonly code: ErrorCode;
  public readonly details?: Record<string, any>;
  public readonly statusCode: number;
  /**
   * What the caller should do next, written for an API client or a coding
   * agent ("Send the request again with ..."). API v1 shows it next to the
   * message; a route that has none gets the default for the code.
   */
  public readonly hint?: string;

  constructor(
    code: ErrorCode,
    message: string,
    details?: Record<string, any>,
    statusCode?: number,
    hint?: string,
  ) {
    super(message);
    this.name = "AppError";
    this.code = code;
    this.details = details;
    this.statusCode = statusCode ?? DEFAULT_STATUS[code];
    this.hint = hint;
  }

  toJSON() {
    return {
      code: this.code,
      message: this.message,
      details: this.details,
      statusCode: this.statusCode,
    };
  }
}

export class ValidationError extends AppError {
  constructor(
    message: string,
    details?: Record<string, any>,
    hint?: string,
    /** For a subclass with a code of its own (`NotPublishableError`). */
    code: ErrorCode = "VALIDATION_ERROR",
    statusCode = 400,
  ) {
    super(code, message, details, statusCode, hint);
    this.name = "ValidationError";
  }
}

/**
 * An automation that cannot run as it is: going live, a test run, or a save
 * of a live one. `details.reasons` lists every problem, as the builder's
 * go-live dialog shows them.
 */
export class NotPublishableError extends ValidationError {
  constructor(message: string, reasons: string[]) {
    super(
      message,
      { reasons },
      "Fix every problem in details.reasons, save the draft, then try again.",
      "NOT_PUBLISHABLE",
      409,
    );
    this.name = "NotPublishableError";
  }
}

/**
 * Invalid form input, by field. `fieldErrors` uses zod's flattened shape so a
 * form can show each message next to its field; `general` is for failures
 * that belong to no single field.
 */
export class FormValidationError extends ValidationError {
  constructor(
    public readonly fieldErrors: Record<string, string[] | undefined>,
    public readonly formErrors: string[] = [],
    message = "Validation failed",
  ) {
    super(message, { fieldErrors, formErrors });
    this.name = "FormValidationError";
  }

  /** The error for one field. */
  static field(field: string, message: string): FormValidationError {
    return new FormValidationError({ [field]: [message] });
  }
}

/**
 * The email provider refused a send or did not answer. The message is meant
 * for the user: it carries the provider's own reason.
 */
export class ProviderError extends AppError {
  constructor(message: string, details?: Record<string, any>) {
    super("EXTERNAL_SERVICE_ERROR", message, details, 502);
    this.name = "ProviderError";
  }
}

export class NotFoundError extends AppError {
  constructor(resource: string, identifier?: string | number) {
    const message = identifier
      ? `${resource} with ID ${identifier} not found`
      : `${resource} not found`;
    super("NOT_FOUND", message, { resource, identifier }, 404);
    this.name = "NotFoundError";
  }
}

/**
 * The user may see the record but not change it (a managed viewer role).
 * Only thrown where a read is allowed, so it reveals nothing the user cannot
 * already see; anything they may not read fails with `NotFoundError`.
 */
export class ForbiddenError extends AppError {
  constructor(resource: string, message = `You can view this ${resource.toLowerCase()} but not change it`, hint?: string) {
    super("FORBIDDEN", message, { resource }, 403, hint);
    this.name = "ForbiddenError";
  }
}

/**
 * The API key (or token) is valid but lacks the permission the route needs:
 * `send` for the sending routes, `manage` for API v1.
 */
export class PermissionRequiredError extends AppError {
  constructor(public readonly permission: string) {
    super(
      "PERMISSION_REQUIRED",
      `This API key does not have the "${permission}" permission.`,
      { permission },
      403,
      `Create an API key with the "${permission}" permission in Settings → Keys and use it for this request.`,
    );
    this.name = "PermissionRequiredError";
  }
}

/**
 * Who an API caller may send test emails to: the members of the project's
 * organization (Senlo Cloud), or the project owner alone (self-hosted, where
 * there are no organizations).
 */
/**
 * Whose addresses a test may go to: the organization's members (managed),
 * the project owner (self-hosted), or, for a test through the host's
 * sandbox (the workspace cannot send yet), members with a confirmed address.
 */
export type TestRecipientScope = "organization" | "owner" | "sandbox";

/**
 * A test send through the API to an address it may not mail: API and MCP
 * callers may only mail the organization's own members, or on a self-hosted
 * instance the project owner. The message and hint say which, since an agent
 * repeats them to its user.
 */
export class RecipientNotAllowedError extends AppError {
  constructor(
    public readonly allowed: string[],
    public readonly scope: TestRecipientScope = "organization",
  ) {
    super(
      "RECIPIENT_NOT_ALLOWED",
      scope === "owner"
        ? "Tests go only to the project owner's address."
        : scope === "sandbox"
          ? "This workspace cannot send from its own domain yet, so tests go through Senlo's sandbox, and only to members of the organization with a confirmed address."
          : "Tests go only to members of the workspace's organization.",
      { allowed, scope },
      403,
      RecipientNotAllowedError.hintFor(allowed, scope),
    );
    this.name = "RecipientNotAllowedError";
  }

  private static hintFor(allowed: string[], scope: TestRecipientScope): string {
    if (scope === "owner") {
      return allowed.length
        ? `Send the test to ${allowed.join(", ")}. On a self-hosted instance that is the only address tests go to; to reach another one, send through a trigger from code instead.`
        : "The project owner has no email address, so no test can be sent through the API.";
    }
    if (scope === "sandbox") {
      return allowed.length
        ? `Send the test to one of: ${allowed.join(", ")}. To test on another address, invite it to the organization and have it confirmed. To email your customers, add and verify your sending domain on the Domains page; sending turns on after a short review.`
        : "No member of this organization has a confirmed address yet. Confirm your email address, then send the test again.";
    }
    return allowed.length
      ? `Send the test to one of: ${allowed.join(", ")}. To test on another address, invite it to the organization first.`
      : "No member of this workspace has an address to send tests to.";
  }
}

/** An `Idempotency-Key` already used for a different request (another body or operation). */
export class IdempotencyKeyReusedError extends AppError {
  constructor() {
    super(
      "IDEMPOTENCY_KEY_REUSED",
      "This Idempotency-Key was already used for a different request.",
      undefined,
      409,
      "Use a new Idempotency-Key for a new request; reuse a key only to retry the exact same request.",
    );
    this.name = "IdempotencyKeyReusedError";
  }
}

/** The first request with this `Idempotency-Key` has not finished yet. */
export class IdempotencyInProgressError extends AppError {
  constructor() {
    super(
      "IDEMPOTENCY_IN_PROGRESS",
      "A request with this Idempotency-Key is still being processed.",
      { retryAfter: 1 },
      409,
      "Wait a second and retry with the same key: you will get the first request's answer.",
    );
    this.name = "IdempotencyInProgressError";
  }
}

export class UnauthorizedError extends AppError {
  constructor(message = "Unauthorized", hint?: string) {
    super("UNAUTHORIZED", message, undefined, 401, hint);
    this.name = "UnauthorizedError";
  }
}

export class RateLimitedError extends AppError {
  /**
   * `message` names the limit when the caller can do something about it (an
   * agent sending test after test); the hint always says how long to wait.
   */
  constructor(retryAfter: number, message = "Too many attempts. Please wait a moment and try again.") {
    super("RATE_LIMITED", message, { retryAfter }, 429, `Wait ${retryAfter} seconds, then retry.`);
    this.name = "RateLimitedError";
  }
}

/**
 * A project already holds the most records of a kind that API v1 may create
 * (`PROJECT_CAPS`): a guard against an agent creating in a loop, the same on
 * every plan and install. Not a plan limit, so not `QUOTA_EXCEEDED`.
 */
export class LimitReachedError extends AppError {
  constructor(resource: string, limit: number) {
    super(
      "LIMIT_REACHED",
      `This workspace already has ${limit} ${resource}, the most that can be created through the API.`,
      { resource, limit },
      409,
      `Reuse or update an existing one (list them first) instead of creating another. If the old ones are not needed, ask the user to delete them in Senlo.`,
    );
    this.name = "LimitReachedError";
  }
}

/**
 * The host's sandbox (test emails for a workspace that cannot send yet) has
 * sent all it allows for this organization. Only sending from its own domain helps now.
 */
export class SandboxLimitError extends AppError {
  constructor(public readonly limit: number) {
    super(
      "SANDBOX_LIMIT_REACHED",
      `This organization has used all ${limit} test emails of Senlo's sandbox.`,
      { limit },
      403,
      "Add and verify your sending domain on the Domains page; once it is reviewed and sending is on, tests and real sends go out from it. Retrying does not help.",
    );
    this.name = "SandboxLimitError";
  }
}

/** A plan limit (managed `QuotaPolicy`) forbids the action; the reason is shown as is. */
export class QuotaExceededError extends AppError {
  constructor(reason: string) {
    super("QUOTA_EXCEEDED", reason, undefined, 402);
    this.name = "QuotaExceededError";
  }
}

export class DatabaseError extends AppError {
  constructor(message: string, details?: Record<string, any>) {
    super("DATABASE_ERROR", message, details, 500);
    this.name = "DatabaseError";
  }
}

/**
 * A workflow step failed for a reason that may pass: a network failure or
 * timeout, a 5xx or 429 from the user's URL, the database or queue briefly
 * unreachable. The automation worker lets BullMQ retry the job (with
 * backoff); on the last attempt the step's `onError` applies. Every other
 * error of a step is permanent and applies `onError` at once.
 */
export class RetryableStepError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RetryableStepError";
  }
}

/**
 * A workflow step cannot act now and waits at its place until `until`
 * (the host's sending limit is full, IHO-106). The automation worker moves
 * the job to that time without spending an attempt; the run stays at the
 * step, and the step runs again then.
 */
export class StepDeferredError extends Error {
  constructor(
    public readonly until: Date,
    message = `Waiting until ${until.toISOString()}`,
  ) {
    super(message);
    this.name = "StepDeferredError";
  }
}

/**
 * How long a send may wait for the host's sending limit (IHO-106, decided
 * 2026-12-29): an automation step from its first wait, a queued email from
 * its first deferral. After that it fails with a reason; a reminder three
 * days late is no longer the email it was.
 */
export const MAX_SEND_WAIT_MS = 3 * 24 * 60 * 60 * 1000;
