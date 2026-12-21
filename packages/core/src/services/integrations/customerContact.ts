// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import { z } from "zod";
import type { Contact } from "../../domain";
import type { ContactRepository } from "../../ports";
import type { AudienceService } from "../audienceService";
import { UnusableWebhookError, type BillingUpdate } from "./types";

export type CustomerContacts = Pick<ContactRepository, "findByEmailAnyCase" | "update">;

const EmailSchema = z.string().trim().toLowerCase().email();

/**
 * The contact of a service's customer, by email whatever its case; a new one
 * without `contact_added`. The app's own name for a contact is kept. A
 * customer without a usable email is an `UnusableWebhookError`.
 */
export async function contactForCustomer(
  contacts: CustomerContacts,
  audience: Pick<AudienceService, "addContactQuietly">,
  projectId: number,
  customer: BillingUpdate["customer"],
): Promise<Contact> {
  const parsed = EmailSchema.safeParse(customer.email ?? "");
  if (!parsed.success) {
    throw new UnusableWebhookError(
      customer.email?.trim() ? "The customer's email address is not valid." : "The customer has no email address.",
    );
  }
  const name = customer.name?.trim() || null;
  const known = await contacts.findByEmailAnyCase(projectId, parsed.data);
  if (!known) return audience.addContactQuietly({ projectId, email: parsed.data, name });
  if (name && !known.name) return (await contacts.update(known.id, { name })) ?? known;
  return known;
}
