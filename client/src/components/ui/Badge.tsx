import type { ReactNode } from 'react';

type BadgeTone = 'gold' | 'sage' | 'amber' | 'burgundy' | 'neutral';

const toneStyles: Record<BadgeTone, string> = {
  gold: 'bg-champagne/60 text-gold-text border-antique-gold/50',
  sage: 'bg-sage/10 text-sage border-sage/30',
  amber: 'bg-amber/10 text-amber border-amber/30',
  burgundy: 'bg-burgundy/10 text-burgundy border-burgundy/30',
  neutral: 'bg-cream text-walnut border-champagne',
};

export function Badge({
  tone = 'neutral',
  className = '',
  children,
}: {
  tone?: BadgeTone;
  className?: string;
  children: ReactNode;
}) {
  return (
    <span
      className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 font-sans text-xs font-semibold tracking-wide ${toneStyles[tone]} ${className}`}
    >
      {children}
    </span>
  );
}
