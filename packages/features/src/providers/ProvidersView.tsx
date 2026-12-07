"use client";

import React from "react";
import type { EmailProviderType, PublicEmailProvider } from "@senlo/core";
import { Card, Button, ProviderIcon } from "@senlo/ui";
import { Trash2, Plus, Pencil, AlertTriangle } from "lucide-react";
import { ErrorScreen } from "../shared/ErrorScreen";
import { PageSkeleton } from "../shared/Skeletons";
import { EMAIL_PROVIDER_OPTIONS } from "./catalog";
import { ProviderPicker } from "./ProviderPicker";

interface ProviderCardProps {
  icon: React.ReactNode;
  name: string;
  createdAt: Date;
  details: React.ReactNode;
  /** Shown under the details, e.g. when the stored credentials cannot be read. */
  warning?: string;
  onDelete: () => void;
  onEdit?: () => void;
}

function ProviderCard({
  icon,
  name,
  createdAt,
  details,
  warning,
  onDelete,
  onEdit,
}: ProviderCardProps) {
  return (
    <Card className="p-6 flex flex-col h-full group">
      <div className="flex items-start justify-between mb-4">
        <div className="p-2.5 bg-[color:var(--sl-color-accent-tint)] rounded-lg text-[color:var(--sl-color-accent-hover)]">{icon}</div>
        <div className="flex items-center gap-2">
          {onEdit && (
            <button
              onClick={onEdit}
              className="text-zinc-400 hover:text-zinc-600 transition-colors cursor-pointer"
              title="Edit settings"
            >
              <Pencil size={18} />
            </button>
          )}
          <button
            onClick={onDelete}
            className="text-zinc-400 hover:text-red-600 transition-colors cursor-pointer"
            title="Delete"
          >
            <Trash2 size={18} />
          </button>
        </div>
      </div>

      <h3 className="font-bold text-lg text-zinc-900">{name}</h3>
      <p className="text-sm text-zinc-500 mt-1 mb-6">{details}</p>
      {warning && (
        <p className="-mt-3 mb-6 flex items-start gap-2 rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-800">
          <AlertTriangle size={16} className="mt-0.5 shrink-0" />
          {warning}
        </p>
      )}

      <div className="mt-auto pt-4 border-t border-zinc-100">
        <div className="text-[10px] text-zinc-400 font-medium uppercase tracking-wider">
          Added {new Date(createdAt).toLocaleDateString("en-GB")}
        </div>
      </div>
    </Card>
  );
}

/** No providers yet: the catalog itself, so the first provider is one click away. */
function EmptyProviders({ onPick }: { onPick: (type: EmailProviderType) => void }) {
  return (
    <Card className="p-8">
      <h3 className="text-lg font-semibold text-zinc-900">Connect your email provider</h3>
      <p className="text-zinc-500 mt-1 mb-6">
        Senlo sends through a provider account of your own. Choose one to connect it.
      </p>
      {/* A short catalog is read at a glance; a long one needs the search. The page scrolls, not the grid. */}
      <ProviderPicker onPick={onPick} search={EMAIL_PROVIDER_OPTIONS.length > 12} />
    </Card>
  );
}

const Field = ({ label, value }: { label: string; value: React.ReactNode }) => (
  <>
    {label}: <span className="font-medium text-zinc-700">{value}</span>
  </>
);

export interface ProvidersViewProps {
  emailProviders: PublicEmailProvider[];
  isLoading?: boolean;
  /** Set when loading failed; replaces the lists. */
  error?: string | null;
  onRetry?: () => void;
  /** With a type when a card of the empty state was clicked: the dialog opens on that form. */
  onAddEmailProvider: (type?: EmailProviderType) => void;
  onEditEmailProvider: (provider: PublicEmailProvider) => void;
  onDeleteEmailProvider: (provider: PublicEmailProvider) => void;
}

/** The providers page: the email sending providers. */
export function ProvidersView({
  emailProviders,
  isLoading,
  error,
  onRetry,
  onAddEmailProvider,
  onEditEmailProvider,
  onDeleteEmailProvider,
}: ProvidersViewProps) {
  if (isLoading) {
    return <PageSkeleton variant="cards" />;
  }

  if (error) {
    return <ErrorScreen title="Failed to load providers" description={error} onRetry={onRetry} />;
  }

  return (
    <main className="max-w-7xl mx-auto py-10 px-8">
      <div className="flex items-center justify-between mb-8">
        <div className="space-y-1">
          <h1 className="text-2xl font-bold text-zinc-900">Providers</h1>
          <p className="text-zinc-500">Manage the services your emails are sent through.</p>
        </div>
        <Button onClick={() => onAddEmailProvider()}>
          <Plus size={16} />
          Add Provider
        </Button>
      </div>
      {emailProviders.length === 0 ? (
        <EmptyProviders onPick={onAddEmailProvider} />
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
          {emailProviders.map((provider) => (
            <ProviderCard
              key={provider.id}
              icon={<ProviderIcon type={provider.type} size={24} />}
              name={provider.name}
              createdAt={provider.createdAt}
              details={<Field label="Type" value={provider.type} />}
              warning={
                provider.configUnreadable
                  ? "Credentials can't be decrypted. Edit the provider and enter them again."
                  : undefined
              }
              onEdit={() => onEditEmailProvider(provider)}
              onDelete={() => onDeleteEmailProvider(provider)}
            />
          ))}
        </div>
      )}
    </main>
  );
}
