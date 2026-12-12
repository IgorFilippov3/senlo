import { MarkerType } from "@xyflow/react";
import { ExitNode } from "./ExitNode";
import { StepNode } from "./StepNode";
import { AbTestNode } from "./AbTestNode";

/** Every step type's card, shared by the editor canvas and the preview. */
export const STEP_NODE_TYPES = {
  trigger: StepNode,
  action: StepNode,
  ab_test: AbTestNode,
  delay: StepNode,
  condition: StepNode,
  wait_event: StepNode,
  update_contact: StepNode,
  http_request: StepNode,
  send_slack: StepNode,
  send_discord: StepNode,
  send_teams: StepNode,
  send_telegram: StepNode,
  send_sms: StepNode,
  exit: ExitNode,
};

export const defaultEdgeOptions = {
  markerEnd: { type: MarkerType.ArrowClosed, width: 14, height: 14, color: "#d8d0c0" },
};
