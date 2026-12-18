const SIZE_CLASSES = {
  sm: 'h-9 w-9',
  md: 'h-10 w-10',
  lg: 'h-14 w-14',
  xl: 'h-16 w-16',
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
      className={`inline-flex shrink-0 items-center justify-center overflow-hidden rounded-full border border-antique-gold/65 bg-black shadow-sm ${SIZE_CLASSES[size]} ${className}`}
    >
      <img
        src="/foodforest-logo.jpg"
        alt={alt}
        className="h-full w-full scale-[1.22] object-cover object-center"
      />
    </span>
  );
}
