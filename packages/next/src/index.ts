// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * Server side of the Next.js adapter. A host (self-hosted `apps/web`, the
 * managed app) builds one `SenloHost` in its composition root and gets from
 * here everything that is the same in every host: route handlers, the
 * action transport, error mapping, rate limits and page loaders.
 *
 * Core, ui, features and editor stay free of Next; this package is the one
 * place that imports it.
 */
export { createSenloHost, type SenloHost } from "./host";
export {
  errorResponse,
  validateId,
  withErrorHandling,
  withFormErrors,
  type ActionResult,
  type FormActionResult,
} from "./errors";
export {
  CLIENT_IP_HEADER,
  RATE_LIMITS,
  clientIp,
  createRateLimit,
  type RateLimitBucket,
  type RateLimitOptions,
  type SenloRateLimit,
  type TrustedClientIp,
} from "./rate-limit";
export { confirmLeavingResponse, pixelResponse, requestMetadata } from "./tracking";
export { handleIntegrationWebhook, handleProviderWebhook } from "./webhooks";
export { validateApiKey, type ApiAuthResult } from "./api-auth";
export type { ApiCall, ApiCallLog } from "./api-calls";
export { createSenloRoutes, type SenloRoutes } from "./routes";
export {
  dispatchPublicAction,
  dispatchSenloAction,
  type SenloEditorActions,
  type SenloPublicActionName,
  type SenloPublicActions,
  type SenloServerActionName,
  type SenloServerActions,
} from "./actions";
export {
  loadContactPage,
  loadSegmentPage,
  loadEditorPage,
  loadTriggerPage,
  loadEventsPage,
  loadWorkflowPage,
  type ContactPageProps,
  type SegmentPageProps,
  type EditorPageData,
  type EditorPageProps,
  type TriggerPageProps,
  type WorkflowPageProps,
} from "./loaders";
