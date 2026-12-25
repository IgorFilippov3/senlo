import React from "react";
import { Server } from "lucide-react";
import { cn } from "../../lib/cn";
import { PROVIDER_LOGOS } from "./provider-logos";
import styles from "./provider-icon.module.css";

/** Letters for a provider without its own mark in `PROVIDER_LOGOS` (or without a mono one, where mono is asked for). */
const MONOGRAMS: Record<string, string> = {
  RESEND: "R",
  SES: "SES",
  POSTMARK: "P",
  SENDGRID: "SG",
  MAILJET: "MJ",
  MAILGUN: "MG",
  CLOUDFLARE: "CF",
  GROUNDMAIL: "GM",
  MAILTRAP: "MT",
  TENEO: "TN",
  TWILIO: "TW",
  STRIPE: "ST",
  PADDLE: "PD",
  // Senlo sending, the host's own (Senlo Cloud).
  SENLO: "S",
};

/** The letters for a provider type: its own, or the first two of an unknown type. */
export function providerMonogram(type: string): string {
  const key = type.toUpperCase();
  return MONOGRAMS[key] ?? key.replace(/[^A-Z0-9]/g, "").slice(0, 2);
}

/** Whether a provider type has its own mark in this variant (else `ProviderIcon` draws letters). */
export function hasProviderLogo(type: string, variant: "color" | "mono" = "color"): boolean {
  const logo = PROVIDER_LOGOS[type.toUpperCase()];
  return Boolean(variant === "mono" ? logo?.mono : logo?.color);
}

export interface ProviderIconProps {
  /** The provider's type, as stored: `RESEND`, `SES`, `SMTP`... Case does not matter. */
  type: string;
  /** Side of the square, in px. */
  size?: number;
  /**
   * Draw letters (and the SMTP glyph) in a bordered box of their own. A provider's own mark is
   * drawn without the box, at the full size: marks differ in shape, and a box makes that uneven.
   */
  tile?: boolean;
  /**
   * `color` (default): the brand's own colours, where a provider is picked.
   * `mono`: one tone in `currentColor`, for rows of logos on a page; a
   * provider without a one-colour mark shows its monogram.
   */
  variant?: "color" | "mono";
  className?: string;
}

/**
 * The icon of an email provider or of a connected service (Stripe): its own mark if one is registered, a monogram
 * otherwise, a server glyph for plain SMTP. Decorative: always next to the
 * provider's name, so it is hidden from screen readers. No hooks, so it
 * renders in server components too (a host's marketing pages).
 */
export function ProviderIcon({ type, size = 20, tile = false, variant = "color", className }: ProviderIconProps) {
  const key = type.toUpperCase();
  const Logo = variant === "mono" ? PROVIDER_LOGOS[key]?.mono : PROVIDER_LOGOS[key]?.color;
  const letters = providerMonogram(key);
  // Three letters need a smaller face than one to fit the same square.
  const fontSize = Math.round(size * (tile ? 0.5 : 0.62) * (letters.length > 2 ? 0.72 : letters.length > 1 ? 0.88 : 1));

  return (
    <span
      aria-hidden="true"
      data-provider={key}
      data-variant={variant}
      // A mark stands on its own; the box is for letters and the SMTP glyph, which have no shape of their own.
      className={cn(styles.icon, tile && (Logo ? styles.mark : styles.tile), className)}
      style={{ width: size, height: size }}
    >
      {Logo ? (
        <Logo />
      ) : key === "SMTP" ? (
        <Server />
      ) : (
        <span className={styles.monogram} style={{ fontSize }}>
          {letters}
        </span>
      )}
    </span>
  );
}
