export interface CollabCodeLogoProps {
  variant?: 'sandbox' | 'compact';
  size?: number;
}

export function CollabCodeLogo({ variant = 'compact', size = 28 }: CollabCodeLogoProps) {
  const gradId = variant === 'sandbox' ? 'cc-logo-sandbox' : 'cc-logo-compact';
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 10 }}>
      <svg width={size} height={size} viewBox="0 0 44 44" fill="none" aria-hidden="true">
        <defs>
          <linearGradient id={gradId} x1="0" y1="0" x2="44" y2="44" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#6d28d9" />
            <stop offset="100%" stopColor="#db2777" />
          </linearGradient>
        </defs>
        <rect x="2" y="2" width="40" height="40" rx="12" fill={`url(#${gradId})`} />
        <path
          d="M17 15L10.5 22L17 29"
          stroke="#ffffff"
          strokeWidth="3.2"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <path
          d="M27 15L33.5 22L27 29"
          stroke="#fde68a"
          strokeWidth="3.2"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <circle cx="22" cy="18.5" r="2.2" fill="#ffffff" />
        <circle cx="22" cy="25.5" r="2.2" fill="#fbcfe8" />
      </svg>
      <span style={{ fontWeight: 800, letterSpacing: '-0.02em', fontSize: variant === 'sandbox' ? 18 : 16 }}>
        {variant === 'sandbox' ? 'CollabCode Sandbox' : 'CollabCode'}
      </span>
    </span>
  );
}

export default CollabCodeLogo;