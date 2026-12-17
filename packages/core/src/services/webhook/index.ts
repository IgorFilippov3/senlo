// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

export * from "./types";
export * from "./webhookService";
export { resendWebhookAdapter, readResendTags } from "./resend";
export { postmarkWebhookAdapter, POSTMARK_SECRET_HEADER } from "./postmark";
export {
  groundmailWebhookAdapter,
  readGroundmailTags,
  parseGroundmailSignature,
  signGroundmailPayload,
  GROUNDMAIL_SIGNATURE_HEADER,
  GROUNDMAIL_TOLERANCE_SECONDS,
} from "./groundmail";
export {
  teneoWebhookAdapter,
  readTeneoTags,
  signTeneoPayload,
  TENEO_ID_HEADER,
  TENEO_METADATA_HEADER,
  TENEO_SIGNATURE_HEADER,
  TENEO_TIMESTAMP_HEADER,
  TENEO_TOLERANCE_SECONDS,
} from "./teneo";
export { mailjetWebhookAdapter, readMailjetPayload, readBasicPassword } from "./mailjet";
export {
  sendGridWebhookAdapter,
  sendGridMessageId,
  isFreshTimestamp,
  SENDGRID_MAX_AGE_SECONDS,
  SENDGRID_SIGNATURE_HEADER,
  SENDGRID_TIMESTAMP_HEADER,
} from "./sendgrid";
export {
  createSnsVerifier,
  fetchSnsUrl,
  isSnsCertUrl,
  isSnsUrl,
  parseSnsEnvelope,
  snsStringToSign,
  snsUrlRegion,
  topicRegion,
  type SnsEnvelope,
  type SnsFetch,
  type SnsMessageType,
  type SnsVerifier,
} from "./sns";
export { createSesWebhookAdapter, sesWebhookAdapter, type SesWebhookOptions } from "./ses";
