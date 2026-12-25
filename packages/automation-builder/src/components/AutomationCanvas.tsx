import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  Background,
  BackgroundVariant,
  Controls,
  ReactFlow,
  ReactFlowProvider,
  applyNodeChanges,
  getViewportForBounds,
  type Node,
  type Viewport,
  type NodeChange,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import "../styles.css";
import type { IntegrationProvider, WorkflowNodeStats } from "@senlo/core";
import { Button, Dialog } from "@senlo/ui";
import { useAutomationStore } from "../store/automationStore";
import { EDGE_TYPE, PLACEHOLDER_TYPE, layoutWorkflow } from "../layout/layoutWorkflow";
import type { BuilderEvent } from "../events/options";
import { BuilderProvider, type BuilderFieldSuggestions, type BuilderSegment, type BuilderTrigger } from "./BuilderContext";
import { DeleteStepDialog } from "./DeleteStepDialog";
import { SidePanel } from "./SidePanel";
import { WorkflowEdge } from "./edges/WorkflowEdge";
import { PlaceholderNode } from "./nodes/PlaceholderNode";
import { STEP_NODE_TYPES, defaultEdgeOptions } from "./nodes/nodeTypes";

const nodeTypes = { ...STEP_NODE_TYPES, [PLACEHOLDER_TYPE]: PlaceholderNode };

const edgeTypes = { [EDGE_TYPE]: WorkflowEdge };

interface Props {
  triggers?: BuilderTrigger[];
  stats?: WorkflowNodeStats[];
  /** The workspace's events, offered wherever a step names one. */
  events?: BuilderEvent[];
  /** The workspace's segments: triggers and conditions can name one. */
  segments?: BuilderSegment[];
  /** Field names for the rule builder. */
  fieldSuggestions?: BuilderFieldSuggestions;
  /** Days the workspace keeps its event history; shown next to history rules. */
  historyRetentionDays?: number | null;
  /** Each A/B test step's winner, by node id (from the A/B tests tab). */
  abWinners?: Record<string, string | null>;
  /** Step types left out of the add menus, e.g. `send_sms` where the host has no SMS. */
  hiddenStepTypes?: readonly string[];
  /** Opens the code that sends the automation's events (the trigger panel's link). */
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

const NO_FIELDS: BuilderFieldSuggestions = { contact: [], event: [] };

/**
 * The automation canvas. Steps are laid out from the graph's structure and
 * cannot be dragged; the canvas itself pans and zooms. A step is added from
 * a `+` (at an open end, or on an edge to insert it) and set up in the side
 * panel.
 */
export const AutomationCanvas = ({
  triggers = [],
  stats = [],
  events = [],
  segments,
  fieldSuggestions = NO_FIELDS,
  historyRetentionDays,
  abWinners,
  hiddenStepTypes,
  onOpenConnect,
  renderEmail,
  onCreateEmail,
  onCreateEvent,
  connectedApps,
  onConnectApp,
}: Props) => {
  const { nodes, edges, nodeStats, selectedNodeId, setSelectedNodeId, setNodeStats, validationError, setValidationError } =
    useAutomationStore();
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const statsString = JSON.stringify(stats);
  useEffect(() => {
    setNodeStats(stats);
  }, [statsString, setNodeStats]);

  const layout = useMemo(
    () => layoutWorkflow(nodes, edges, { selectedId: selectedNodeId, withStats: new Set(Object.keys(nodeStats)) }),
    [nodes, edges, selectedNodeId, nodeStats],
  );

  // The canvas keeps its own copy so React Flow can record measurements on it.
  const [flowNodes, setFlowNodes] = useState<Node[]>([]);
  useEffect(() => {
    setFlowNodes((prev) => {
      const measured = new Map(prev.map((n) => [n.id, n.measured]));
      return layout.nodes.map((n) => ({ ...n, measured: measured.get(n.id) ?? n.measured }));
    });
  }, [layout.nodes]);
  const onNodesChange = useCallback(
    (changes: NodeChange[]) => setFlowNodes((current) => applyNodeChanges(changes, current)),
    [],
  );

  // Where the flow opens: fitted to the canvas, computed before the first
  // paint from the layout (steps have fixed sizes) and the canvas's size.
  // A fitView after mount waited for React Flow to measure the steps, so the
  // flow showed at the default viewport (top left) first and then jumped.
  const containerRef = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState<{ width: number; height: number } | null>(null);
  useLayoutEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const update = () => {
      if (el.clientWidth > 0 && el.clientHeight > 0) setSize({ width: el.clientWidth, height: el.clientHeight });
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // Once per loaded workflow (the store outlives the page): the flow is
  // mounted again for another workflow, keyed by its first step.
  const firstId = nodes[0]?.id ?? null;
  const viewports = useRef(new Map<string, Viewport>());
  let initialViewport: Viewport | null = null;
  if (firstId && size && layout.nodes.length > 0) {
    initialViewport = viewports.current.get(firstId) ?? null;
    if (!initialViewport) {
      let minX = Infinity;
      let minY = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;
      for (const n of layout.nodes) {
        minX = Math.min(minX, n.position.x);
        minY = Math.min(minY, n.position.y);
        maxX = Math.max(maxX, n.position.x + (n.width ?? 0));
        maxY = Math.max(maxY, n.position.y + (n.height ?? 0));
      }
      initialViewport = getViewportForBounds(
        { x: minX, y: minY, width: maxX - minX, height: maxY - minY },
        size.width,
        size.height,
        0.5,
        1,
        0.2,
      );
      viewports.current.set(firstId, initialViewport);
    }
  }

  const onKeyDown = (event: React.KeyboardEvent) => {
    if (event.key !== "Delete" && event.key !== "Backspace") return;
    if (!selectedNodeId) return;
    const active = document.activeElement;
    if (active?.tagName === "INPUT" || active?.tagName === "TEXTAREA" || (active as HTMLElement)?.isContentEditable) return;
    const node = nodes.find((n) => n.id === selectedNodeId);
    if (node && node.type !== "trigger") setDeletingId(node.id);
  };

  const closeError = () => setValidationError(null);

  return (
    <BuilderProvider value={{ triggers, events, segments, fieldSuggestions, historyRetentionDays, abWinners, hiddenStepTypes, onOpenConnect, renderEmail, onCreateEmail, onCreateEvent, connectedApps, onConnectApp }}>
      <div className="flex h-full w-full overflow-hidden bg-zinc-50" onKeyDown={onKeyDown}>
        <div ref={containerRef} className="relative flex-1">
          {/* Mounted once the opening viewport is known: never drawn in the wrong place first. */}
          {(initialViewport || !firstId) && (
          <ReactFlow
            key={firstId ?? "empty"}
            defaultViewport={initialViewport ?? undefined}
            nodes={flowNodes.length > 0 || !firstId ? flowNodes : layout.nodes}
            edges={layout.edges}
            nodeTypes={nodeTypes}
            edgeTypes={edgeTypes}
            defaultEdgeOptions={defaultEdgeOptions}
            onNodesChange={onNodesChange}
            onNodeClick={(_, node) => {
              if (node.type !== PLACEHOLDER_TYPE) setSelectedNodeId(node.id);
            }}
            onPaneClick={() => setSelectedNodeId(null)}
            nodesDraggable={false}
            nodesConnectable={false}
            elementsSelectable={false}
            edgesFocusable={false}
            panOnScroll
            minZoom={0.3}
            maxZoom={1.5}
            deleteKeyCode={null}
            proOptions={{ hideAttribution: true }}
          >
            {/* Dots scale with zoom: a lighter or smaller dot vanishes on the canvas once fitView zooms out. */}
            <Background variant={BackgroundVariant.Dots} gap={22} size={2} color="#c9c0ae" />
            <Controls position="bottom-left" showInteractive={false} className="sl-flow-controls" />
          </ReactFlow>
          )}
        </div>
        <SidePanel triggers={triggers} onDelete={setDeletingId} />

        <DeleteStepDialog nodeId={deletingId} onClose={() => setDeletingId(null)} />

        <Dialog
          isOpen={validationError !== null}
          onClose={closeError}
          title="Can't add this step"
          footer={<Button onClick={closeError}>Got it</Button>}
        >
          <p className="text-sm text-gray-500">{validationError}</p>
        </Dialog>
      </div>
    </BuilderProvider>
  );
};

export const AutomationBuilder = (props: Props) => (
  <ReactFlowProvider>
    <AutomationCanvas {...props} />
  </ReactFlowProvider>
);
