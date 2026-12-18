export interface QrValidateResponse {
  restaurant: {
    name: string;
    currency: string;
    taxRate: number;
    serviceChargeRate: number;
  };
  table: {
    label: string;
    zone: string;
    capacity: number;
    status: string;
  };
  qrStatus: 'ACTIVE' | 'REVOKED';
  paymentMode: 'CASH_ONLY' | 'CASH_OR_CARD_TEST';
}

export interface StripePublicConfig {
  enabled: boolean;
  mode: 'test';
  publishableKey: string | null;
  currency: 'INR';
}

export interface BoundSession {
  guestSessionId: string;
  tableSessionId: string;
  table: { id: string; label: string; zone: string };
  restaurant: { id: string; name: string; currency: string };
  paymentMode?: 'CASH_ONLY' | 'CASH_OR_CARD_TEST';
  expiresAt?: string;
  guestToken?: string;
}

export interface ModifierOption {
  id: string;
  name: string;
  priceDelta: number;
  isAvailable?: boolean;
}

export interface ModifierGroup {
  id: string;
  name: string;
  isRequired: boolean;
  minSelect: number;
  maxSelect: number;
  options: ModifierOption[];
}

export interface CustomerMenuItem {
  id: string;
  categoryId: string;
  stationName?: string | null;
  name: string;
  description: string;
  price: number;
  imageUrl: string | null;
  isAvailable: boolean;
  prepTimeMin: number;
  dietaryTags: string[];
  allergens: string[];
  modifierGroups: ModifierGroup[];
}

export interface CustomerMenuCategory {
  id: string;
  name: string;
  description: string | null;
  sortOrder: number;
  items: CustomerMenuItem[];
}

export interface MenuResponse {
  restaurant: {
    id: string;
    name: string;
    slug: string;
    currency: string;
    taxRate: string;
    serviceChargeRate: string;
  };
  categories: CustomerMenuCategory[];
}

export interface CartModifierSnapshot {
  id: string;
  name: string;
  priceDelta: number;
}

export interface CartItem {
  key: string;
  menuItem: CustomerMenuItem;
  quantity: number;
  notes: string;
  selectedOptionIds: string[];
  selectedModifiers: CartModifierSnapshot[];
  unitTotal: number;
  unavailableReason?: string;
}

export interface SessionOrdersData {
  orders: Array<{
    id: string;
    orderNumber: string;
    status: 'PENDING_CONFIRMATION' | 'CONFIRMED' | 'PREPARING' | 'READY' | 'SERVED' | 'CANCELLED';
    subtotal: number;
    estimatedPrepMinutes: number | null;
    cancelReason?: string | null;
    createdAt: string;
    table?: { label: string; zone: string };
    items: Array<{
      id: string;
      itemName: string;
      quantity: number;
      lineTotal: number;
      modifiers?: Array<{ id: string; nameSnapshot: string; priceDelta: string | number }>;
    }>;
    statusHistory?: Array<{
      id: string;
      toStatus: string;
      reason: string | null;
      createdAt: string;
    }>;
    payments: Array<{
      id: string;
      status: string;
      method?: 'CASH' | 'CARD';
      provider?: string;
      stripePaymentIntentId?: string | null;
      cardBrand?: string | null;
      cardLast4?: string | null;
      failureMessage?: string | null;
      amount: number;
      receiptNumber: string | null;
    }>;
  }>;
  bill: {
    id: string;
    invoiceNumber: string;
    subtotal: number;
    taxAmount: number;
    serviceCharge: number;
    totalAmount: number;
    paidAmount: number;
    status: string;
  } | null;
}

export function validateModifierSelections(
  groups: ModifierGroup[],
  selectedOptionIds: string[],
): Record<string, string> {
  const errors: Record<string, string> = {};
  for (const group of groups) {
    const optionIds = new Set(group.options.map((o) => o.id));
    const count = selectedOptionIds.filter((id) => optionIds.has(id)).length;
    const minRequired = group.isRequired ? Math.max(1, group.minSelect) : group.minSelect;

    if (count < minRequired) {
      errors[group.id] =
        minRequired === 1
          ? `Please select an option for ${group.name}`
          : `Select at least ${minRequired} options for ${group.name}`;
    } else if (count > group.maxSelect) {
      errors[group.id] = `Select at most ${group.maxSelect} option(s) for ${group.name}`;
    }
  }
  return errors;
}

export function reconcileCartWithMenu(
  savedCart: CartItem[],
  liveCategories: CustomerMenuCategory[],
): CartItem[] {
  const itemMap = new Map<string, CustomerMenuItem>();
  for (const cat of liveCategories) {
    for (const item of cat.items) {
      itemMap.set(item.id, item);
    }
  }

  return savedCart.map((cartItem) => {
    const live = itemMap.get(cartItem.menuItem.id);
    if (!live) {
      return {
        ...cartItem,
        unavailableReason: 'This item is no longer on the menu. Remove it to continue.',
      };
    }
    if (!live.isAvailable) {
      return {
        ...cartItem,
        menuItem: live,
        unavailableReason: `${live.name} is currently unavailable. Remove it to continue.`,
      };
    }

    const liveOptMap = new Map(
      live.modifierGroups.flatMap((g) => g.options.map((o) => [o.id, o])),
    );

    const validSelectedIds: string[] = [];
    const refreshedModifiers: CartModifierSnapshot[] = [];

    for (const optId of cartItem.selectedOptionIds) {
      const liveOpt = liveOptMap.get(optId);
      if (liveOpt) {
        validSelectedIds.push(liveOpt.id);
        refreshedModifiers.push({
          id: liveOpt.id,
          name: liveOpt.name,
          priceDelta: liveOpt.priceDelta,
        });
      }
    }

    const modDelta = refreshedModifiers.reduce((acc, m) => acc + m.priceDelta, 0);
    const groupErrors = validateModifierSelections(live.modifierGroups, validSelectedIds);
    const hasMissingRequiredMod = Object.keys(groupErrors).length > 0;

    return {
      ...cartItem,
      menuItem: live,
      selectedOptionIds: validSelectedIds,
      selectedModifiers: refreshedModifiers,
      unitTotal: live.price + modDelta,
      unavailableReason: hasMissingRequiredMod
        ? 'Required customization options changed. Tap Edit to update.'
        : undefined,
    };
  });
}
