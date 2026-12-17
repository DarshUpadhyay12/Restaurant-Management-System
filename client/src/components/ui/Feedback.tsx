import type { ReactNode } from 'react';

export function SkeletonBlock({ className = '' }: { className?: string }) {
  return <div className={`animate-pulse rounded-lg bg-champagne/60 ${className}`} />;
}

export function EmptyState({
  icon,
  title,
  description,
  action,
}: {
  icon: ReactNode;
  title: string;
  description: string;
  action?: ReactNode;
}) {
  return (
    <div className="flex flex-col items-center justify-center rounded-2xl border border-dashed border-champagne bg-cream/50 px-6 py-12 text-center">
      <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-full border border-champagne bg-ivory text-gold-text">
        {icon}
      </div>
      <h3 className="font-serif text-lg font-semibold text-espresso">{title}</h3>
      <p className="mt-1 max-w-md text-sm text-walnut">{description}</p>
      {action && <div className="mt-5">{action}</div>}
    </div>
  );
}
