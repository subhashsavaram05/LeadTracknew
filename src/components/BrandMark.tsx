import React from 'react';

interface BrandMarkProps {
  inverted?: boolean;
  size?: 'sm' | 'md' | 'lg';
}

export const BrandMark: React.FC<BrandMarkProps> = ({ inverted = false, size = 'md' }) => {
  const dim = size === 'sm' ? 28 : size === 'lg' ? 40 : 32;
  return (
    <span className="inline-flex items-center gap-2.5 shrink-0 select-none">
      <svg
        width={dim}
        height={dim}
        viewBox="0 0 64 64"
        fill="none"
        aria-hidden="true"
        className="shrink-0"
      >
        <rect width="64" height="64" rx="14" fill={inverted ? '#1E3F6F' : '#0B1F3A'} />
        <rect x="14" y="36" width="8" height="14" rx="2.5" fill="#3B82F6" />
        <rect x="28" y="28" width="8" height="22" rx="2.5" fill="#60A5FA" />
        <rect x="42" y="20" width="8" height="30" rx="2.5" fill="#FFFFFF" />
        <path
          d="M15 29L30 18L38 23L49 13"
          stroke="#93C5FD"
          strokeWidth="3"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
      <span
        className={`font-display font-bold tracking-tight whitespace-nowrap ${
          size === 'lg' ? 'text-2xl' : size === 'sm' ? 'text-base' : 'text-lg'
        } ${inverted ? 'text-white' : 'text-navy-900'}`}
      >
        LeadTrack
      </span>
    </span>
  );
};
