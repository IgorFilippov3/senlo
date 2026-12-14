import type React from "react";

/**
 * A provider's own mark, by provider type (`RESEND`, `SES`, ...).
 *
 * These are mostly other companies' trademarks, so each one comes from that
 * company's brand page, under its terms, and is added here by hand as a
 * component that returns the official SVG (with `fill="currentColor"` if the
 * brand allows a single colour). Teneo's mark was contributed by Teneo itself.
 * A type without an entry shows its monogram instead; nothing else has to
 * change.
 */
export const PROVIDER_LOGOS: Record<string, React.ComponentType<React.SVGProps<SVGSVGElement>>> = {
  TENEO: (props) => (
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32" {...props}>
      <rect width="32" height="32" rx="7" fill="#0B7352" />
      <polyline
        points="4,16 9,16 11.5,9 14.5,22.5 17,16 21,16"
        fill="none"
        stroke="#fff"
        strokeWidth="2"
        strokeLinejoin="round"
        strokeLinecap="round"
      />
      <polygon points="21,12 28,16 21,20" fill="#fff" />
    </svg>
  ),
};
