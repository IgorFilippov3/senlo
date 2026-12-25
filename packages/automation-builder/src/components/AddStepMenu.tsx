import React from "react";
import { DropdownMenu } from "@senlo/ui";
import { STEP_META, stepMenu } from "./nodes/stepMeta";
import { useBuilderContext } from "./BuilderContext";
import { TriggerTile } from "./TriggerList";

interface AddStepMenuProps {
  types: readonly string[];
  onSelect: (type: string) => void;
  /** The button that opens the menu. */
  children: React.ReactElement;
}

/** The steps to add, in sections, each with a line on what it does. */
export const AddStepMenu = ({ types, onSelect, children }: AddStepMenuProps) => {
  const { hiddenStepTypes = [] } = useBuilderContext();
  const columns = stepMenu(types.filter((type) => !hiddenStepTypes.includes(type)));
  return (
    <DropdownMenu
      align="center"
      side="bottom"
      trigger={children}
      columns={columns.map((sections) =>
        sections.map((section) => ({
          label: section.label,
          items: section.types.map((type) => {
            const { kind, description, icon, tone } = STEP_META[type];
            return { label: kind, description, icon: <TriggerTile icon={icon} tone={tone} />, onClick: () => onSelect(type) };
          }),
        })),
      )}
    />
  );
};
