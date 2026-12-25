"use client";

import * as React from "react";
import * as DropdownMenuPrimitive from "@radix-ui/react-dropdown-menu";
import { cn } from "../../lib/cn";
import "./dropdown-menu.css";

interface DropdownMenuItem {
  label: string;
  /** A second line under the label; the icon then takes the size it has. */
  description?: string;
  icon?: React.ReactNode;
  onClick?: () => void;
  className?: string;
  disabled?: boolean;
}

interface DropdownMenuSection {
  label: string;
  items: DropdownMenuItem[];
}

interface DropdownMenuProps {
  trigger: React.ReactNode;
  items?: DropdownMenuItem[];
  /** For a long menu, in place of `items`: titled sections in columns side by side, one under another on a narrow screen. */
  columns?: DropdownMenuSection[][];
  className?: string;
  align?: "start" | "center" | "end";
  side?: "top" | "right" | "bottom" | "left";
}

function MenuItem({ item }: { item: DropdownMenuItem }) {
  return (
    <DropdownMenuPrimitive.Item
      className={cn("sl-dropdown-item", item.description && "sl-dropdown-item--described", item.className)}
      onClick={item.onClick}
      disabled={item.disabled}
    >
      {item.icon && <span className="sl-dropdown-item-icon">{item.icon}</span>}
      {item.description ? (
        <span className="sl-dropdown-item-text">
          <span className="sl-dropdown-item-label">{item.label}</span>
          <span className="sl-dropdown-item-description">{item.description}</span>
        </span>
      ) : (
        <span>{item.label}</span>
      )}
    </DropdownMenuPrimitive.Item>
  );
}

const DropdownMenu = React.forwardRef<
  React.ElementRef<typeof DropdownMenuPrimitive.Content>,
  DropdownMenuProps
>(({ trigger, items = [], columns, className, align = "end", side = "bottom" }, ref) => {
  return (
    <DropdownMenuPrimitive.Root>
      <DropdownMenuPrimitive.Trigger asChild>
        {trigger}
      </DropdownMenuPrimitive.Trigger>

      <DropdownMenuPrimitive.Portal>
        <DropdownMenuPrimitive.Content
          ref={ref}
          align={align}
          side={side}
          sideOffset={4}
          collisionPadding={8}
          className={cn("sl-dropdown-content", columns && "sl-dropdown-content--columns", className)}
        >
          {columns
            ? columns.map((sections, column) => (
                <div key={column} className="sl-dropdown-column">
                  {sections.map((section) => (
                    <DropdownMenuPrimitive.Group key={section.label}>
                      <DropdownMenuPrimitive.Label className="sl-dropdown-section-label">{section.label}</DropdownMenuPrimitive.Label>
                      {section.items.map((item) => (
                        <MenuItem key={item.label} item={item} />
                      ))}
                    </DropdownMenuPrimitive.Group>
                  ))}
                </div>
              ))
            : items.map((item, index) => <MenuItem key={index} item={item} />)}
        </DropdownMenuPrimitive.Content>
      </DropdownMenuPrimitive.Portal>
    </DropdownMenuPrimitive.Root>
  );
});

DropdownMenu.displayName = "DropdownMenu";

export { DropdownMenu };
export type { DropdownMenuItem, DropdownMenuSection, DropdownMenuProps };
