import React from "react";
import { X, Trash2, LogOut } from "lucide-react";
import { useAutomationStore } from "../store/automationStore";
import {
  Button,
  Input,
  Label,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  FormField,
  Textarea,
} from "@senlo/ui";
import { STEP_META } from "./nodes/stepMeta";
import { TriggerConfig } from "./TriggerConfig";
import { OnErrorField } from "./OnErrorField";
import { ConditionConfig } from "./ConditionConfig";
import { DelayConfig } from "./DelayConfig";
import { WaitEventConfig } from "./WaitEventConfig";
import { HttpRequestConfig } from "./HttpRequestConfig";
import { SendSlackConfig } from "./SendSlackConfig";
import { SendDiscordConfig } from "./SendDiscordConfig";
import { SendTeamsConfig } from "./SendTeamsConfig";
import { SendTelegramConfig } from "./SendTelegramConfig";
import { SendSmsConfig } from "./SendSmsConfig";
import { AbTestConfig } from "./AbTestConfig";
import { useBuilderContext } from "./BuilderContext";
import { abTestToEmail, emailToAbTest } from "../store/graphOps";

interface Trigger {
  id: number;
  name: string;
}

interface Props {
  triggers?: Trigger[];
  /** Asks to delete a step; the canvas confirms first. */
  onDelete: (nodeId: string) => void;
}

export const SidePanel = ({ triggers = [], onDelete }: Props) => {
  const { selectedNodeId, nodes, updateNodeData, setSelectedNodeId, convertNode } =
    useAutomationStore();
  const { abWinners, renderEmail } = useBuilderContext();

  const node = nodes.find((n) => n.id === selectedNodeId);

  if (!node) return null;

  const renderConfig = () => {
    switch (node.type) {
      case "trigger":
        return (
          <div className="space-y-4">
            <TriggerConfig data={node.data} onChange={(data) => updateNodeData(node.id, data)} />
            <FormField>
              <Label>Label</Label>
              <Input
                value={(node.data.label as string) || ""}
                onChange={(e) =>
                  updateNodeData(node.id, { label: e.target.value })
                }
                placeholder="e.g. Trial started"
              />
            </FormField>
          </div>
        );
      case "action":
        return (
          <div className="space-y-4">
            <FormField>
              <Label>Email</Label>
              <Select
                value={String(
                  node.data.triggerId || "",
                )}
                onValueChange={(val) =>
                  updateNodeData(node.id, { triggerId: val })
                }
              >
                <SelectTrigger>
                  <SelectValue placeholder="Choose an email" />
                </SelectTrigger>
                <SelectContent>
                  {triggers.length > 0 ? (
                    triggers.map((t) => (
                      <SelectItem key={t.id} value={String(t.id)}>
                        {t.name}
                      </SelectItem>
                    ))
                  ) : (
                    <SelectItem value="none" disabled>
                      No emails yet: create a trigger first
                    </SelectItem>
                  )}
                </SelectContent>
              </Select>
              <p className="text-[10px] text-zinc-500 mt-1">
                The workspace's triggers: each has a template and a sender.
              </p>
            </FormField>
            {Number(node.data.triggerId) > 0 && renderEmail?.(Number(node.data.triggerId))}
            <FormField>
              <Label>Step name</Label>
              <Input
                value={(node.data.label as string) || ""}
                onChange={(e) =>
                  updateNodeData(node.id, { label: e.target.value })
                }
                placeholder="e.g. Welcome Email"
              />
            </FormField>
            <OnErrorField
              type="action"
              value={node.data.onError}
              onChange={(onError) => updateNodeData(node.id, { onError })}
            />
            <Button
              variant="outline"
              className="w-full"
              onClick={() => convertNode(node.id, "ab_test", emailToAbTest(node.data))}
            >
              Turn into A/B test
            </Button>
          </div>
        );
      case "ab_test":
        return (
          <AbTestConfig
            data={node.data}
            triggers={triggers}
            winner={abWinners?.[node.id] ?? null}
            onChange={(data) => updateNodeData(node.id, data)}
            onEndTest={() => convertNode(node.id, "action", abTestToEmail(node.data, abWinners?.[node.id] ?? null))}
          />
        );
      case "delay":
        return <DelayConfig data={node.data} onChange={(data) => updateNodeData(node.id, data)} />;
      case "condition":
        return (
          <ConditionConfig nodeId={node.id} data={node.data} onChange={(data) => updateNodeData(node.id, data)} />
        );
      case "wait_event":
        return <WaitEventConfig data={node.data} onChange={(data) => updateNodeData(node.id, data)} />;
      case "http_request":
        return <HttpRequestConfig data={node.data} onChange={(data) => updateNodeData(node.id, data)} />;
      case "send_slack":
        return <SendSlackConfig data={node.data} onChange={(data) => updateNodeData(node.id, data)} />;
      case "send_discord":
        return <SendDiscordConfig data={node.data} onChange={(data) => updateNodeData(node.id, data)} />;
      case "send_teams":
        return <SendTeamsConfig data={node.data} onChange={(data) => updateNodeData(node.id, data)} />;
      case "send_telegram":
        return <SendTelegramConfig data={node.data} onChange={(data) => updateNodeData(node.id, data)} />;
      case "send_sms":
        return <SendSmsConfig data={node.data} onChange={(data) => updateNodeData(node.id, data)} />;
      case "update_contact":
        return (
          <div className="space-y-4">
            <FormField>
              <Label>Field Updates (JSON)</Label>
              <Textarea
                value={JSON.stringify(node.data.updates || {}, null, 2)}
                onChange={(e) => {
                  try {
                    const updates = JSON.parse(e.target.value);
                    updateNodeData(node.id, { updates });
                  } catch (err) {
                    // Ignore invalid JSON while typing
                  }
                }}
                placeholder='{ "tags": ["warmed"], "plan": "pro" }'
                className="font-mono text-[10px] min-h-[120px]"
              />
              <p className="text-[10px] text-gray-400 mt-1">
                Enter field/value pairs to update on the contact. Use "tags"
                array to append tags. "phone" sets the contact's number
                (E.164, e.g. "+14155552671").
              </p>
            </FormField>
            <FormField>
              <Label>Step name</Label>
              <Input
                value={(node.data.label as string) || ""}
                onChange={(e) =>
                  updateNodeData(node.id, { label: e.target.value })
                }
                placeholder="e.g. Mark as Warmed"
              />
            </FormField>
            <OnErrorField
              type="update_contact"
              value={node.data.onError}
              onChange={(onError) => updateNodeData(node.id, { onError })}
            />
          </div>
        );
      case "exit":
        return (
          <div className="space-y-4 text-center py-8">
            <LogOut size={48} className="mx-auto text-red-200" />
            <p className="text-sm text-gray-500">
              This node explicitly ends the automation journey for the contact.
            </p>
          </div>
        );
      default:
        return <div>No configuration available for this node type.</div>;
    }
  };

  const meta = STEP_META[node.type ?? ""];
  const Icon = meta?.icon;

  return (
    <div className="w-80 border-l border-gray-200 bg-white h-full flex flex-col shadow-lg overflow-y-auto">
      <div className="p-4 border-b border-gray-100 flex items-center justify-between sticky top-0 bg-white z-10">
        <div className="flex items-center gap-2.5">
          {Icon && (
            <div className="flex size-8 items-center justify-center rounded-lg border border-gray-200 bg-gray-50">
              <Icon size={16} strokeWidth={1.75} className={meta.tone} />
            </div>
          )}
          <h2 className="text-[15px] font-semibold text-gray-900">
            {meta?.kind ?? node.type}
          </h2>
        </div>
        <Button
          variant="ghost"
          size="icon"
          onClick={() => setSelectedNodeId(null)}
          className="h-8 w-8 text-gray-400 hover:text-gray-600"
        >
          <X size={18} />
        </Button>
      </div>
      <div className="p-4 flex-1">{renderConfig()}</div>
      <div className="p-4 border-t border-gray-100 flex flex-col gap-4 bg-gray-50">
        {node.type !== "trigger" && (
          <Button
            variant="outline"
            onClick={() => onDelete(node.id)}
            className="w-full text-red-600 border-red-100 hover:bg-red-50 hover:text-red-700 h-9 text-sm"
          >
            <Trash2 size={14} className="mr-2" />
            Delete step
          </Button>
        )}
        <div className="text-[10px] text-gray-400">Step ID: {node.id}</div>
      </div>

    </div>
  );
};
