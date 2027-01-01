// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

export { TRACKER_FUNCTION, TRACKER_SCRIPT } from "./script";

/** Where the host serves the script. */
export const TRACKER_PATH = "/s.js";

const attr = (value: string) => value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");

/**
 * The tag the install screen shows: a queue first, so `senlo.push([...])`
 * works before the script loads, then the script itself, async.
 */
export function trackerSnippet({ baseUrl, siteKey, consentRequired = false }: { baseUrl: string; siteKey: string; consentRequired?: boolean }): string {
  const src = `${baseUrl.replace(/\/+$/, "")}${TRACKER_PATH}`;
  const consent = consentRequired ? ` data-consent="required"` : "";
  return `<script>window.senlo = window.senlo || [];</script>\n<script async src="${attr(src)}" data-key="${attr(siteKey)}"${consent}></script>`;
}
