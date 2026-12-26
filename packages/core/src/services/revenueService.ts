// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import { minorAmount } from "../billing-events";
import type { ContactEvent, IntegrationProvider, RevenueAmount, Workflow, WorkflowRevenue } from "../domain";
import type { IIntegrationRepository, IRevenueRepository, RevenueSum } from "../ports";
import { addUpRevenue, inCurrencyOrder, REVENUE_WINDOW_DAYS } from "../revenue";
import { INTEGRATION_ADAPTERS } from "./integrations/adapters";

const WINDOW_MS = REVENUE_WINDOW_DAYS * 24 * 60 * 60 * 1000;

/** What a connected service says about a payment or a refund, besides the event's payload. */
export interface PaymentSource {
  provider: IntegrationProvider;
  /** Paid with a test key: no real money. */
  testMode: boolean;
  /** The service's ids of the payment, or of the one a refund is for; empty when it does not say. */
  paymentIds: readonly string[];
  /** When it happened: a webhook may come days later. */
  at: Date;
}

/** Whether an event of this name may change automation revenue. */
export const isRevenueEvent = (name: string): boolean => name === "payment_succeeded" || name === "refund_issued";

/**
 * Automation revenue: a payment belongs to the automation email the contact
 * clicked last in the 7 days before it. Ordinary renewals would have come
 * anyway and are left out; a refund is taken off the payment it is for.
 */
export class RevenueService {
  constructor(
    private readonly revenue: IRevenueRepository,
    /** Which services are connected, and whether with a test key. */
    private readonly integrations: Pick<IIntegrationRepository, "findByProject">,
  ) {}

  /** What the automation earned since then, in all and by email step. */
  async ofAutomation(
    { id, projectId }: Pick<Workflow, "id" | "projectId">,
    since: Date,
  ): Promise<{ total: WorkflowRevenue; byStep: Map<string, RevenueAmount[]> }> {
    const { connected, testProviders } = await this.services(projectId);
    const sums = await this.revenue.sums({ workflowId: id }, { since, testProviders });
    const total = totalOf(sums, connected);
    return { total, byStep: groupRevenue(sums, (s) => s.nodeId, total.amounts) };
  }

  /** What all the workspace's automations earned since then. */
  async ofProject(projectId: number, since: Date): Promise<WorkflowRevenue> {
    const { connected, testProviders } = await this.services(projectId);
    return totalOf(await this.revenue.sums({ projectId }, { since, testProviders }), connected);
  }

  /** What each variant of the automation's A/B tests earned, over the whole test: by step, then by variant. */
  async ofVariants({ id, projectId }: Pick<Workflow, "id" | "projectId">): Promise<Map<string, Map<string, RevenueAmount[]>>> {
    const { testProviders } = await this.services(projectId);
    const sums = (await this.revenue.sums({ workflowId: id }, { testProviders })).filter((s) => s.variant !== "");
    return new Map(
      [...new Set(sums.map((s) => s.nodeId))].map((nodeId) => {
        const ofStep = sums.filter((s) => s.nodeId === nodeId);
        return [nodeId, groupRevenue(ofStep, (s) => s.variant, addUpRevenue(ofStep))];
      }),
    );
  }

  /**
   * Test payments are for trying it out: they show while the service's test
   * key is connected, and are gone from the reports with a live one.
   */
  private async services(projectId: number): Promise<{ connected: boolean; testProviders: IntegrationProvider[] }> {
    const connected = (await this.integrations.findByProject(projectId)).filter((i) => i.status !== "pending" && !i.configUnreadable);
    const inTestMode = connected.filter((i) => INTEGRATION_ADAPTERS.find((a) => a.provider === i.provider)?.describe(i.config).testMode);
    return { connected: connected.length > 0, testProviders: inTestMode.map((i) => i.provider) };
  }

  /**
   * Counts a stored event, if it is a payment or a refund that counts. Safe
   * to repeat: an event is counted once. `source` is null for an event of
   * the user's own app.
   */
  async record(event: ContactEvent, source: PaymentSource | null = null): Promise<void> {
    if (!isRevenueEvent(event.name)) return;
    const money = moneyOf(event.payload);
    if (!money) return;
    const { projectId, contactId } = event;
    const at = source?.at ?? event.createdAt;
    // An event with a key may be forgotten and stored anew under another id, one without cannot.
    const eventKey = event.idempotencyKey === null ? `event:${event.id}` : `key:${event.idempotencyKey}`;
    const entry = { projectId, contactId, ...money, eventKey };

    if (event.name === "refund_issued") {
      await this.revenue.recordRefund({
        ...entry,
        refundedAt: at,
        of: source && { provider: source.provider, paymentIds: source.paymentIds },
      });
      return;
    }
    if (event.payload.payment_kind === "renewal") return;
    await this.revenue.recordPayment({
      ...entry,
      paidAt: at,
      clickedSince: new Date(at.getTime() - WINDOW_MS),
      provider: source?.provider ?? null,
      paymentId: source?.paymentIds[0] ?? null,
      testMode: source?.testMode ?? false,
    });
  }
}

const totalOf = (sums: readonly RevenueSum[], connected: boolean): WorkflowRevenue => ({
  amounts: addUpRevenue(sums),
  testMode: sums.some((s) => s.testPayments > 0),
  connected,
});

function groupRevenue<T extends RevenueAmount>(
  sums: readonly T[],
  keyOf: (sum: T) => string,
  whole: readonly RevenueAmount[],
): Map<string, RevenueAmount[]> {
  const order = whole.map((a) => a.currency);
  return new Map(
    [...new Set(sums.map(keyOf))].map((key) => [key, inCurrencyOrder(addUpRevenue(sums.filter((s) => keyOf(s) === key)), order)]),
  );
}

/** The payload is the user's own when their app sends the event: anything may be in it. */
function moneyOf({ amount, currency }: Record<string, unknown>): { currency: string; amountMinor: number } | null {
  if (typeof amount !== "number" || typeof currency !== "string") return null;
  const code = currency.trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(code)) return null;
  const amountMinor = minorAmount(amount, code);
  return Number.isSafeInteger(amountMinor) && amountMinor > 0 ? { currency: code, amountMinor } : null;
}
