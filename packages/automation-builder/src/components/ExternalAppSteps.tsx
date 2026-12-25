// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import React from "react";
import {
  BILLING_EVENTS_OF,
  BILLING_EVENT_INFO,
  BILLING_EVENT_LABELS,
  INTEGRATION_PROVIDERS,
  PROVIDER_NAMES,
  type BillingEventType,
  type IntegrationProvider,
} from "@senlo/core";
import { Button, ProviderIcon } from "@senlo/ui";
import { appsBySection, appsToOffer, type ExternalStep } from "../triggers/apps";
import { useBuilderContext } from "./BuilderContext";
import { CardHeading, ChoiceList, ChoiceRow } from "./TriggerList";

interface StepsProps {
  step: ExternalStep;
  onStep: (step: ExternalStep) => void;
  /** The event the trigger has now, when it is one of an app. */
  current: { provider: IntegrationProvider; event: string } | null;
  onChoose: (provider: IntegrationProvider, event: BillingEventType) => void;
  /** To the list of triggers. */
  onBack: () => void;
  onCancel?: () => void;
  headingRef: React.Ref<HTMLHeadingElement>;
}

/** Choosing an external app's event: which app, then what happens there. Nothing is changed before the event. */
export function ExternalAppSteps({ step, onStep, current, onChoose, onBack, onCancel, headingRef }: StepsProps) {
  const { connectedApps = [], onConnectApp } = useBuilderContext();

  if (step.at === "events") {
    const { app, chosen } = step;
    return (
      <div>
        <CardHeading ref={headingRef} onBack={chosen ? () => onStep({ at: "apps", all: !connectedApps.includes(app) }) : onBack} onCancel={onCancel}>
          What happens in {PROVIDER_NAMES[app]}
        </CardHeading>
        <ChoiceList>
          {BILLING_EVENTS_OF[app].map((event) => (
            <ChoiceRow
              key={event}
              label={BILLING_EVENT_LABELS[event]}
              description={BILLING_EVENT_INFO[event].description}
              chosen={current?.provider === app && current.event === event}
              onClick={() => onChoose(app, event)}
            />
          ))}
        </ChoiceList>
        {!chosen && connectedApps.length < INTEGRATION_PROVIDERS.length && (
          <Button variant="ghost" size="sm" className="mt-2" onClick={() => onStep({ at: "apps", all: true })}>
            Connect another app
          </Button>
        )}
      </div>
    );
  }

  return (
    <div>
      <CardHeading ref={headingRef} onBack={onBack} onCancel={onCancel}>
        Choose an app
      </CardHeading>
      <div className="space-y-4">
        {appsBySection(appsToOffer(connectedApps, step.all)).map(({ section, apps }) => (
          <section key={section}>
            <h4 className="mb-1 text-xs font-medium text-gray-500">{section}</h4>
            <ChoiceList>
              {apps.map((app) => {
                const open = () => onStep({ at: "events", app, chosen: true });
                const connected = connectedApps.includes(app);
                return (
                  <ChoiceRow
                    key={app}
                    icon={<ProviderIcon type={app} size={36} />}
                    label={PROVIDER_NAMES[app]}
                    description={connected ? "Connected" : "Connect it with an API key"}
                    chosen={current?.provider === app}
                    onClick={() => (connected || !onConnectApp ? open() : onConnectApp(app, open))}
                  />
                );
              })}
            </ChoiceList>
          </section>
        ))}
      </div>
    </div>
  );
}

/** The chosen event of the app, and whether it can come. */
export function ExternalEvent({ provider, event, onChange }: { provider: IntegrationProvider; event: BillingEventType; onChange: () => void }) {
  const { connectedApps, onConnectApp } = useBuilderContext();
  const name = PROVIDER_NAMES[provider] ?? provider;
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-3 rounded-lg border border-gray-200 p-3">
        <ProviderIcon type={provider} size={28} />
        <div className="min-w-0 flex-1">
          <p className="text-xs text-gray-500">{name}</p>
          <p className="text-[13px] font-medium text-gray-900">{BILLING_EVENT_LABELS[event] ?? event}</p>
        </div>
        {connectedApps && (
          <Button variant="ghost" size="sm" onClick={onChange} aria-label="Choose another event">
            Edit
          </Button>
        )}
      </div>
      {connectedApps && !connectedApps.includes(provider) ? (
        <div className="space-y-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs">
          <p className="font-semibold text-gray-900">{name} is not connected</p>
          <p className="text-gray-600">Until it is, this event does not come and nothing starts the automation.</p>
          {onConnectApp && (
            <Button variant="outline" size="sm" onClick={() => onConnectApp(provider)}>
              Connect {name}
            </Button>
          )}
        </div>
      ) : (
        <p className="text-xs text-gray-600">
          {BILLING_EVENT_INFO[event]?.description} {name} sends it by itself, there is no code to write.
        </p>
      )}
    </div>
  );
}
