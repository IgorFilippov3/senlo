// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

const VARIANTS: Record<string, "success" | "warning" | "error" | "secondary"> = {
  DELIVERED: "success",
  SUCCESS: "secondary",
  SENT: "secondary",
  PENDING: "secondary",
  BOUNCED: "error",
  COMPLAINED: "error",
  FAILED: "error",
};

const LABELS: Record<string, string> = {
  SUCCESS: "Accepted",
  SENT: "Accepted",
};

/** A message's status from the send logs, as a badge: "Accepted", "Delivered", "Bounced". */
export function sendStatusBadge(status: string): { label: string; variant: "success" | "warning" | "error" | "secondary" } {
  return {
    label: LABELS[status] ?? status.charAt(0) + status.slice(1).toLowerCase(),
    variant: VARIANTS[status] ?? "secondary",
  };
}
