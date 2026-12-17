import { useEffect, useState } from 'react';
import { motion, useReducedMotion } from 'framer-motion';
import { Clock, Plus, ShoppingBag } from 'lucide-react';
import { resolveApiUrl } from '../../lib/api';
import { formatINR } from '../../lib/format';
import { Badge } from './Badge';

export interface LuxuryDishCardProps {
  name: string;
  description: string;
  priceInr: number;
  dietaryTags?: string[];
  prepTimeMin?: number;
  imageUrl?: string | null;
  isAvailable: boolean;
  inCartCount?: number;
  onSelect: () => void;
}

export function LuxuryDishCard({
  name,
  description,
  priceInr,
  dietaryTags = [],
  prepTimeMin,
  imageUrl,
  isAvailable,
  inCartCount = 0,
  onSelect,
}: LuxuryDishCardProps) {
  const reducedMotion = useReducedMotion();
  const [allow3dTilt, setAllow3dTilt] = useState(false);

  useEffect(() => {
    const mq = window.matchMedia('(hover: hover) and (pointer: fine)');
    setAllow3dTilt(mq.matches);
    const handler = (e: MediaQueryListEvent) => setAllow3dTilt(e.matches);
    mq.addEventListener('change', handler);
    return () => mq.removeEventListener('change', handler);
  }, []);

  const hoverMotion =
    reducedMotion || !isAvailable
      ? undefined
      : allow3dTilt
        ? { y: -6, rotateX: 2, rotateY: -1.5 }
        : { y: -3 };

  return (
    <motion.article
      whileHover={hoverMotion}
      transition={reducedMotion ? { duration: 0 } : { type: 'spring', stiffness: 280, damping: 24 }}
      style={allow3dTilt && !reducedMotion ? { perspective: '1000px' } : undefined}
      className={`group relative flex flex-col overflow-hidden rounded-3xl border border-champagne/90 bg-gradient-to-b from-ivory via-ivory to-cream/90 shadow-editorial transition-all duration-300 hover:border-antique-gold/70 hover:shadow-editorial-lg ${
        !isAvailable ? 'opacity-65' : ''
      }`}
    >
      <div className="relative aspect-[4/3] w-full overflow-hidden bg-champagne/35">
        {imageUrl ? (
          <img
            src={resolveApiUrl(imageUrl)}
            alt={name}
            loading="lazy"
            className="h-full w-full object-cover transition-transform duration-700 ease-out group-hover:scale-105"
          />
        ) : (
          <div className="flex h-full w-full items-center justify-center text-sm text-walnut">
            No image uploaded
          </div>
        )}

        <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-espresso/60 via-espresso/10 to-transparent" />

        <div className="absolute left-3.5 top-3.5 flex flex-wrap gap-1.5">
          {dietaryTags.map((tag) => (
            <Badge key={tag} tone="gold" className="bg-ivory/95 shadow-sm backdrop-blur-sm">
              {tag}
            </Badge>
          ))}
          {!isAvailable && (
            <Badge tone="burgundy" className="bg-ivory/95 shadow-sm">
              Unavailable
            </Badge>
          )}
        </div>

        {inCartCount > 0 && isAvailable && (
          <div className="absolute right-3.5 top-3.5 flex items-center gap-1 rounded-full border border-antique-gold/70 bg-espresso/90 px-2.5 py-1 text-[11px] font-semibold text-gold-champagne shadow-sm backdrop-blur-sm">
            <ShoppingBag className="h-3 w-3" />
            <span>{inCartCount} in cart</span>
          </div>
        )}

        {prepTimeMin !== undefined && (
          <div className="absolute bottom-3.5 left-3.5 flex items-center gap-1.5 rounded-full border border-ivory/20 bg-espresso/80 px-3 py-1 text-[11px] font-medium text-ivory backdrop-blur-md">
            <Clock className="h-3.5 w-3.5 text-gold-champagne" />
            <span>{prepTimeMin} min</span>
          </div>
        )}
      </div>

      <div className="flex flex-1 flex-col p-5 sm:p-6">
        <div className="flex items-start justify-between gap-3">
          <h3 className="font-serif text-xl font-semibold leading-snug text-espresso transition-colors group-hover:text-walnut">
            {name}
          </h3>
          <span className="tabular-nums shrink-0 rounded-full border border-champagne bg-cream px-2.5 py-0.5 font-sans text-base font-bold text-gold-text">
            {priceInr > 0 ? formatINR(priceInr) : '₹0'}
          </span>
        </div>

        {description && (
          <p className="mt-2.5 line-clamp-2 text-sm leading-relaxed text-walnut">{description}</p>
        )}

        <div className="mt-auto pt-5">
          <button
            type="button"
            disabled={!isAvailable}
            onClick={onSelect}
            aria-label={isAvailable ? `Add ${name} to cart` : `${name} is unavailable`}
            className="flex w-full items-center justify-center gap-2 rounded-xl border border-espresso bg-espresso px-4 py-2.5 text-sm font-semibold text-ivory shadow-sm transition-all duration-200 hover:border-antique-gold/70 hover:bg-walnut disabled:cursor-not-allowed disabled:border-champagne disabled:bg-champagne disabled:text-walnut"
          >
            <Plus className="h-4 w-4 text-gold-champagne" />
            <span>{isAvailable ? 'Customize & Add to Cart' : 'Currently Unavailable'}</span>
          </button>
        </div>
      </div>
    </motion.article>
  );
}
