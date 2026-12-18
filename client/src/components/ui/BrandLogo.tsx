const SIZE_CLASSES = {
  sm: 'h-9 w-9',
  md: 'h-11 w-11',
  lg: 'h-14 w-14',
  xl: 'h-20 w-20',
} as const;

export interface BrandLogoProps {
  size?: keyof typeof SIZE_CLASSES;
  className?: string;
  alt?: string;
}

export function BrandLogo({
  size = 'md',
  className = '',
  alt = 'FoodForest logo',
}: BrandLogoProps) {
  return (
    <span
      className={`inline-flex shrink-0 items-center justify-center overflow-hidden rounded-full border border-antique-gold/70 bg-black p-[1px] shadow-sm ${SIZE_CLASSES[size]} ${className}`}
    >
      <img
        src="/foodforest-emblem.png"
        alt={alt}
        className="h-full w-full rounded-full object-contain object-center"
      />
    </span>
  );
}
