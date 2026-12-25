import React, { createContext, useContext } from "react";
import type { EventField, IntegrationProvider, WorkflowNodeStats } from "@senlo/core";
import type { BuilderEvent } from "../events/options";
import { useAutomationStore } from "../store/automationStore";

export interface BuilderTrigger {
  id: number;
  name: string;
}

export interface BuilderSegment {
  id: number;
  name: string;
}

/** Field names the rule builder suggests. */
export interface BuilderFieldSuggestions {
  /** Contact attributes seen in the project. */
  contact: string[];
  /** Fields of the event that starts the automation: described, or carried by its recent events. */
  event: string[];
  /** The described ones among them, with their type and meaning. */
  described?: EventField[];
}

/** What step cards need from the host to describe themselves. */
interface BuilderContextValue {
  triggers: BuilderTrigger[];
  /** The workspace's events, most recent first: what event fields offer. */
  events: BuilderEvent[];
  /** The workspace's segments, for the trigger and the rules that name one. */
  segments?: BuilderSegment[];
  fieldSuggestions: BuilderFieldSuggestions;
  /**
   * Days the workspace keeps its event history (null: forever, undefined:
   * unknown). A history rule cannot look further back.
   */
  historyRetentionDays?: number | null;
  /**
   * A preview (`WorkflowPreview`): no `+`, no selection, and step counts come
   * from `nodeStats` below instead of the editor's store, so a preview never
   * reads or changes the graph of an open editor.
   */
  readOnly?: boolean;
  /** Counts by node id for a read-only canvas. */
  nodeStats?: Record<string, WorkflowNodeStats>;
  /** Each A/B test step's winner (by node id); a missing or null one is still splitting. */
  abWinners?: Record<string, string | null>;
  /** Step types left out of the add menus (the host has no SMS: `send_sms`). Steps already in the graph stay. */
  hiddenStepTypes?: readonly string[];
  /** Opens the code that sends the automation's events; without it the trigger panel only names the endpoint. */
  onOpenConnect?: () => void;
  /** Shows the email a step sends (how it looks, where to edit it) under its select; the host draws it. `subject`: the step's own. */
  renderEmail?: (triggerId: number, subject?: string) => React.ReactNode;
  /** Asks the host for a new email (its form, then `onCreated`); without it the email lists offer only those there are. */
  onCreateEmail?: (request: { name?: string; onCreated: (email: BuilderTrigger) => void }) => void;
  /** Asks the host to describe a new event (its form, then `onCreated` with the name); without it event fields offer only those there are. */
  onCreateEvent?: (request: { name?: string; onCreated: (name: string) => void }) => void;
  /** The connected services, whose events an automation can start on; undefined while unknown: "External app" is not offered then. */
  connectedApps?: readonly IntegrationProvider[];
  /** Asks the host to connect a service (its form, then `onConnected`). */
  onConnectApp?: (app: IntegrationProvider, onConnected?: () => void) => void;
}

const BuilderContext = createContext<BuilderContextValue>({
  triggers: [],
  events: [],
  fieldSuggestions: { contact: [], event: [] },
});

export const BuilderProvider = BuilderContext.Provider;

export const useBuilderContext = () => useContext(BuilderContext);

/** A step's counts: the editor's store, or the preview's own. */
export function useNodeStats(nodeId: string): WorkflowNodeStats | undefined {
  const { readOnly, nodeStats } = useBuilderContext();
  const fromStore = useAutomationStore((state) => state.nodeStats[nodeId]);
  return readOnly ? nodeStats?.[nodeId] : fromStore;
}
