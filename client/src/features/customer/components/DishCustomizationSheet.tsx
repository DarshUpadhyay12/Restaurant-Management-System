import { useEffect, useMemo, useState } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion';
import { Clock, Minus, Plus, X } from 'lucide-react';
import { Badge } from '../../../components/ui/Badge';
import { Button } from '../../../components/ui/Button';
import { resolveApiUrl } from '../../../lib/api';
import { formatINR } from '../../../lib/format';
import {
  validateModifierSelections,
  type CartItem,
  type CartModifierSnapshot,
  type CustomerMenuItem,
} from '../types';

interface DishCustomizationSheetProps {
  item: CustomerMenuItem | null;
  editingCartItem?: CartItem | null;
  onClose: () => void;
  onConfirm: (payload: {
    menuItem: CustomerMenuItem;
    quantity: number;
    notes: string;
    selectedOptionIds: string[];
    selectedModifiers: CartModifierSnapshot[];
    unitTotal: number;
    replacingCartKey?: string;
  }) => void;
}

export function DishCustomizationSheet({
  item,
  editingCartItem,
  onClose,
  onConfirm,
}: DishCustomizationSheetProps) {
  const reducedMotion = useReducedMotion();
  const [quantity, setQuantity] = useState(1);
  const [notes, setNotes] = useState('');
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [showErrors, setShowErrors] = useState(false);

  useEffect(() => {
    if (!item) return;
    if (editingCartItem) {
      setQuantity(editingCartItem.quantity);
      setNotes(editingCartItem.notes);
      setSelectedIds(editingCartItem.selectedOptionIds);
    } else {
      setQuantity(1);
      setNotes('');
      setSelectedIds([]);
    }
    setShowErrors(false);
  }, [editingCartItem, item]);

  useEffect(() => {
    if (!item) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [item, onClose]);

  const groupErrors = useMemo(
    () => (item ? validateModifierSelections(item.modifierGroups, selectedIds) : {}),
    [item, selectedIds],
  );

  const selectedModifiers = useMemo<CartModifierSnapshot[]>(() => {
    if (!item) return [];
    return item.modifierGroups
      .flatMap((g) => g.options)
      .filter((o) => selectedIds.includes(o.id))
      .map((o) => ({ id: o.id, name: o.name, priceDelta: o.priceDelta }));
  }, [item, selectedIds]);

  const unitTotal = useMemo(() => {
    if (!item) return 0;
    const modSum = selectedModifiers.reduce((acc, m) => acc + m.priceDelta, 0);
    return item.price + modSum;
  }, [item, selectedModifiers]);

  const toggleOption = (groupId: string, optionId: string, maxSelect: number) => {
    if (!item) return;
    const group = item.modifierGroups.find((g) => g.id === groupId);
    if (!group) return;
    const groupOptionIds = new Set(group.options.map((o) => o.id));

    setSelectedIds((prev) => {
      const isSelected = prev.includes(optionId);
      if (maxSelect === 1) {
        const withoutGroup = prev.filter((id) => !groupOptionIds.has(id));
        return isSelected && !group.isRequired && group.minSelect === 0
          ? withoutGroup
          : [...withoutGroup, optionId];
      }

      if (isSelected) {
        return prev.filter((id) => id !== optionId);
      }

      const currentGroupCount = prev.filter((id) => groupOptionIds.has(id)).length;
      if (currentGroupCount >= maxSelect) {
        return prev;
      }
      return [...prev, optionId];
    });
  };

  const handleSubmit = () => {
    if (!item) return;
    if (Object.keys(groupErrors).length > 0) {
      setShowErrors(true);
      return;
    }

    onConfirm({
      menuItem: item,
      quantity,
      notes: notes.trim(),
      selectedOptionIds: selectedIds,
      selectedModifiers,
      unitTotal,
      replacingCartKey: editingCartItem?.key,
    });
  };

  return (
    <AnimatePresence>
      {item && (
        <div
          className="fixed inset-0 z-50 flex items-end justify-center sm:items-center sm:p-6"
          role="dialog"
          aria-modal="true"
          aria-labelledby="dish-sheet-title"
        >
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: reducedMotion ? 0 : 0.2 }}
            className="fixed inset-0 bg-espresso/60 backdrop-blur-sm"
            onClick={onClose}
          />

          <motion.div
            initial={reducedMotion ? { opacity: 1 } : { opacity: 0, y: 40 }}
            animate={{ opacity: 1, y: 0 }}
            exit={reducedMotion ? { opacity: 0 } : { opacity: 0, y: 40 }}
            transition={{ duration: reducedMotion ? 0 : 0.25, ease: 'easeOut' }}
            className="relative z-10 flex max-h-[92vh] w-full max-w-lg flex-col overflow-hidden rounded-t-3xl border border-champagne bg-ivory shadow-editorial-lg sm:rounded-2xl"
          >
            {/* Mobile Drag Handle */}
            <div className="flex justify-center pt-2.5 sm:hidden">
              <span className="h-1 w-12 rounded-full bg-champagne" />
            </div>

            <div className="flex items-start justify-between border-b border-champagne px-5 py-4 sm:px-6">
              <div>
                <h2 id="dish-sheet-title" className="font-serif text-2xl font-semibold text-espresso">
                  {item.name}
                </h2>
                <div className="mt-1 flex items-center gap-3 text-xs text-walnut">
                  <span className="tabular-nums font-bold text-gold-text">
                    {formatINR(item.price)}
                  </span>
                  <span className="inline-flex items-center gap-1">
                    <Clock className="h-3.5 w-3.5 text-gold-text" />
                    {item.prepTimeMin} mins
                  </span>
                </div>
              </div>
              <button
                type="button"
                onClick={onClose}
                aria-label="Close dish details"
                className="rounded-lg p-1.5 text-walnut hover:bg-champagne/60 hover:text-espresso"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="flex-1 space-y-5 overflow-y-auto px-5 py-4 sm:px-6">
              {item.imageUrl && (
                <div className="aspect-[4/3] overflow-hidden rounded-2xl border border-champagne bg-cream">
                  <img
                    src={resolveApiUrl(item.imageUrl)}
                    alt={item.name}
                    className="h-full w-full object-cover"
                  />
                </div>
              )}

              {item.description && (
                <p className="text-sm leading-relaxed text-walnut">{item.description}</p>
              )}

              {(item.dietaryTags.length > 0 || item.allergens.length > 0) && (
                <div className="flex flex-wrap gap-1.5">
                  {item.dietaryTags.map((tag) => (
                    <Badge key={tag} tone="gold">
                      {tag}
                    </Badge>
                  ))}
                  {item.allergens.map((allergen) => (
                    <Badge key={allergen} tone="amber">
                      Allergen: {allergen}
                    </Badge>
                  ))}
                </div>
              )}

              {item.modifierGroups.map((group) => {
                const err = showErrors ? groupErrors[group.id] : undefined;
                const isSingle = group.maxSelect === 1;
                const minReq = group.isRequired ? Math.max(1, group.minSelect) : group.minSelect;

                return (
                  <div
                    key={group.id}
                    role={isSingle ? 'radiogroup' : 'group'}
                    aria-label={group.name}
                    className={`space-y-2.5 rounded-2xl border p-4 ${
                      err ? 'border-burgundy/60 bg-burgundy/5' : 'border-champagne bg-cream/65'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div>
                        <p className="text-sm font-semibold text-espresso">{group.name}</p>
                        <p className="text-[11px] text-walnut">
                          {isSingle
                            ? 'Choose 1'
                            : `Select ${minReq > 0 ? `${minReq}–` : 'up to '}${group.maxSelect}`}
                        </p>
                      </div>
                      <Badge tone={minReq > 0 ? 'amber' : 'neutral'}>
                        {minReq > 0 ? 'Required' : 'Optional'}
                      </Badge>
                    </div>

                    <div className="space-y-2 pt-1">
                      {group.options.map((opt) => {
                        const checked = selectedIds.includes(opt.id);
                        return (
                          <label
                            key={opt.id}
                            className={`flex cursor-pointer items-center justify-between rounded-xl border px-3 py-2.5 text-sm transition-colors ${
                              checked
                                ? 'border-espresso bg-ivory text-espresso'
                                : 'border-champagne/80 bg-ivory/60 text-walnut hover:bg-ivory'
                            }`}
                          >
                            <span className="flex items-center gap-2.5">
                              <input
                                type={isSingle ? 'radio' : 'checkbox'}
                                name={`mod-group-${group.id}`}
                                checked={checked}
                                onChange={() => toggleOption(group.id, opt.id, group.maxSelect)}
                                className="h-4 w-4 accent-espresso"
                              />
                              <span className="font-medium">{opt.name}</span>
                            </span>
                            <span className="tabular-nums text-xs font-semibold text-gold-text">
                              {opt.priceDelta > 0 ? `+${formatINR(opt.priceDelta)}` : 'Included'}
                            </span>
                          </label>
                        );
                      })}
                    </div>

                    {err && (
                      <p role="alert" className="text-xs font-semibold text-burgundy">
                        {err}
                      </p>
                    )}
                  </div>
                );
              })}

              <div>
                <label htmlFor="sheet-dish-notes" className="block text-xs font-semibold text-walnut">
                  Kitchen Notes (Optional)
                </label>
                <input
                  id="sheet-dish-notes"
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  maxLength={200}
                  placeholder="Any preparation preference..."
                  className="mt-1.5 h-11 w-full rounded-xl border border-champagne bg-cream px-3.5 text-sm text-espresso placeholder:text-walnut/60"
                />
              </div>
            </div>

            {/* Sticky Action Footer */}
            <div className="flex items-center justify-between gap-3 border-t border-champagne bg-cream/90 px-5 pb-[calc(1rem+env(safe-area-inset-bottom))] pt-4 sm:px-6 sm:pb-4">
              <div className="flex items-center gap-2.5 rounded-xl border border-champagne bg-ivory px-2 py-1">
                <button
                  type="button"
                  onClick={() => setQuantity((q) => Math.max(1, q - 1))}
                  aria-label="Decrease quantity"
                  className="flex h-9 w-9 items-center justify-center rounded-lg text-espresso hover:bg-champagne/60"
                >
                  <Minus className="h-4 w-4" />
                </button>
                <span className="tabular-nums w-6 text-center text-sm font-bold">{quantity}</span>
                <button
                  type="button"
                  onClick={() => setQuantity((q) => Math.min(20, q + 1))}
                  aria-label="Increase quantity"
                  className="flex h-9 w-9 items-center justify-center rounded-lg text-espresso hover:bg-champagne/60"
                >
                  <Plus className="h-4 w-4" />
                </button>
              </div>

              <Button
                onClick={handleSubmit}
                disabled={!item.isAvailable}
                className="flex-1"
                size="lg"
              >
                <span className="tabular-nums">
                  {editingCartItem ? 'Update Item' : 'Add to Tray'} ·{' '}
                  {formatINR(unitTotal * quantity)}
                </span>
              </Button>
            </div>
          </motion.div>
        </div>
      )}
    </AnimatePresence>
  );
}
