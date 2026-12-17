import fs from 'node:fs/promises';
import path from 'node:path';
import { Prisma } from '@prisma/client';
import { prisma } from '../../config/prisma.js';
import { AppError } from '../../middleware/error.middleware.js';
import { recordAuditLog } from '../../utils/audit.js';
import { MENU_UPLOADS_DIR } from './upload.middleware.js';

export async function listAvailableMenuImages() {
  await fs.mkdir(MENU_UPLOADS_DIR, { recursive: true });
  const entries = await fs.readdir(MENU_UPLOADS_DIR, { withFileTypes: true });
  return entries
    .filter((entry) => entry.isFile() && /\.(jpe?g|png|webp)$/i.test(entry.name))
    .map((entry) => ({
      filename: entry.name,
      imageUrl: `/uploads/menu/${entry.name}`,
    }))
    .sort((a, b) => a.filename.localeCompare(b.filename));
}

export async function getPublicMenuByRestaurantSlug(restaurantSlug?: string) {
  const restaurant = await prisma.restaurant.findFirst({
    where: restaurantSlug ? { slug: restaurantSlug, isActive: true } : { isActive: true },
    select: {
      id: true,
      name: true,
      slug: true,
      currency: true,
      taxRate: true,
      serviceChargeRate: true,
    },
    orderBy: { createdAt: 'asc' },
  });

  if (!restaurant) {
    throw new AppError(404, 'RESTAURANT_NOT_FOUND', 'Active restaurant not found');
  }

  const categories = await prisma.menuCategory.findMany({
    where: { restaurantId: restaurant.id, deletedAt: null, isVisible: true },
    orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
    include: {
      items: {
        where: { deletedAt: null },
        orderBy: { name: 'asc' },
        include: {
          station: { select: { id: true, name: true } },
          modifierGroups: {
            include: {
              options: {
                where: { isAvailable: true },
                orderBy: { name: 'asc' },
              },
            },
          },
        },
      },
    },
  });

  return {
    restaurant: {
      ...restaurant,
      taxRate: restaurant.taxRate.toFixed(2),
      serviceChargeRate: restaurant.serviceChargeRate.toFixed(2),
    },
    categories: categories.map((cat) => ({
      id: cat.id,
      name: cat.name,
      description: cat.description,
      sortOrder: cat.sortOrder,
      items: cat.items.map((item) => ({
        id: item.id,
        categoryId: item.categoryId,
        stationId: item.stationId,
        stationName: item.station?.name ?? null,
        name: item.name,
        description: item.description,
        price: Number(item.price.toFixed(2)),
        imageUrl: item.imageUrl,
        isAvailable: item.isAvailable,
        prepTimeMin: item.prepTimeMin,
        dietaryTags: item.dietaryTags,
        allergens: item.allergens,
        modifierGroups: item.modifierGroups.map((g) => ({
          id: g.id,
          name: g.name,
          isRequired: g.isRequired,
          minSelect: g.minSelect,
          maxSelect: g.maxSelect,
          options: g.options.map((o) => ({
            id: o.id,
            name: o.name,
            priceDelta: Number(o.priceDelta.toFixed(2)),
            isAvailable: o.isAvailable,
          })),
        })),
      })),
    })),
  };
}

export async function listAdminCategories(restaurantId: string) {
  return prisma.menuCategory.findMany({
    where: { restaurantId, deletedAt: null },
    orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
    include: {
      _count: {
        select: {
          items: { where: { deletedAt: null } },
        },
      },
    },
  });
}

export async function createCategory(
  actorUserId: string,
  restaurantId: string,
  input: { name: string; description?: string; sortOrder: number; isVisible: boolean },
) {
  return prisma.$transaction(async (tx) => {
    const created = await tx.menuCategory.create({
      data: {
        restaurantId,
        name: input.name,
        description: input.description ?? null,
        sortOrder: input.sortOrder,
        isVisible: input.isVisible,
      },
    });
    await recordAuditLog(
      {
        restaurantId,
        userId: actorUserId,
        action: 'CATEGORY_CREATED',
        entityType: 'MenuCategory',
        entityId: created.id,
        diffJson: { name: created.name },
      },
      tx,
    );
    return created;
  });
}

export async function updateCategory(
  actorUserId: string,
  restaurantId: string,
  categoryId: string,
  input: { name?: string; description?: string; sortOrder?: number; isVisible?: boolean },
) {
  return prisma.$transaction(async (tx) => {
    const existing = await tx.menuCategory.findFirst({
      where: { id: categoryId, restaurantId, deletedAt: null },
    });
    if (!existing) {
      throw new AppError(404, 'CATEGORY_NOT_FOUND', 'Menu category not found');
    }

    const updated = await tx.menuCategory.update({
      where: { id: categoryId },
      data: {
        ...(input.name !== undefined ? { name: input.name } : {}),
        ...(input.description !== undefined ? { description: input.description } : {}),
        ...(input.sortOrder !== undefined ? { sortOrder: input.sortOrder } : {}),
        ...(input.isVisible !== undefined ? { isVisible: input.isVisible } : {}),
      },
    });
    await recordAuditLog(
      {
        restaurantId,
        userId: actorUserId,
        action: 'CATEGORY_UPDATED',
        entityType: 'MenuCategory',
        entityId: updated.id,
        diffJson: input,
      },
      tx,
    );
    return updated;
  });
}

export async function deleteCategory(
  actorUserId: string,
  restaurantId: string,
  categoryId: string,
) {
  return prisma.$transaction(async (tx) => {
    const existing = await tx.menuCategory.findFirst({
      where: { id: categoryId, restaurantId, deletedAt: null },
    });
    if (!existing) {
      throw new AppError(404, 'CATEGORY_NOT_FOUND', 'Menu category not found');
    }

    const activeItemsCount = await tx.menuItem.count({
      where: { categoryId, deletedAt: null },
    });
    if (activeItemsCount > 0) {
      throw new AppError(
        409,
        'CATEGORY_NOT_EMPTY',
        'Move or delete active food items before deleting this category',
      );
    }

    await tx.menuCategory.update({
      where: { id: categoryId },
      data: { deletedAt: new Date(), isVisible: false },
    });

    await recordAuditLog(
      {
        restaurantId,
        userId: actorUserId,
        action: 'CATEGORY_DELETED',
        entityType: 'MenuCategory',
        entityId: categoryId,
      },
      tx,
    );
  });
}

export async function listStations(restaurantId: string) {
  return prisma.kitchenStation.findMany({
    where: { restaurantId },
    orderBy: { name: 'asc' },
  });
}

export async function createStation(
  restaurantId: string,
  input: { name: string; isActive: boolean },
) {
  return prisma.kitchenStation.create({
    data: {
      restaurantId,
      name: input.name,
      isActive: input.isActive,
    },
  });
}

export async function listAdminMenuItems(restaurantId: string) {
  const items = await prisma.menuItem.findMany({
    where: { restaurantId, deletedAt: null },
    orderBy: [{ category: { sortOrder: 'asc' } }, { name: 'asc' }],
    include: {
      category: { select: { id: true, name: true } },
      station: { select: { id: true, name: true } },
      modifierGroups: {
        include: {
          options: { orderBy: { name: 'asc' } },
        },
      },
    },
  });

  return items.map((item) => ({
    ...item,
    price: Number(item.price.toFixed(2)),
    modifierGroups: item.modifierGroups.map((g) => ({
      ...g,
      options: g.options.map((o) => ({
        ...o,
        priceDelta: Number(o.priceDelta.toFixed(2)),
      })),
    })),
  }));
}

interface ModifierGroupInput {
  name: string;
  isRequired: boolean;
  minSelect: number;
  maxSelect: number;
  options: Array<{ name: string; priceDelta: number | string; isAvailable: boolean }>;
}

export async function createMenuItem(
  actorUserId: string,
  restaurantId: string,
  input: {
    categoryId: string;
    stationId?: string | null;
    name: string;
    description: string;
    price: number | string;
    imageUrl?: string | null;
    isAvailable: boolean;
    prepTimeMin: number;
    dietaryTags: string[];
    allergens: string[];
    modifierGroups?: ModifierGroupInput[];
  },
) {
  return prisma.$transaction(async (tx) => {
    const category = await tx.menuCategory.findFirst({
      where: { id: input.categoryId, restaurantId, deletedAt: null },
    });
    if (!category) {
      throw new AppError(400, 'INVALID_CATEGORY', 'Selected category does not exist');
    }

    if (input.stationId) {
      const station = await tx.kitchenStation.findFirst({
        where: { id: input.stationId, restaurantId },
      });
      if (!station) {
        throw new AppError(400, 'INVALID_STATION', 'Selected kitchen station does not exist');
      }
    }

    const created = await tx.menuItem.create({
      data: {
        restaurantId,
        categoryId: input.categoryId,
        stationId: input.stationId ?? null,
        name: input.name,
        description: input.description,
        price: new Prisma.Decimal(input.price),
        imageUrl: input.imageUrl ? input.imageUrl : null,
        isAvailable: input.isAvailable,
        prepTimeMin: input.prepTimeMin,
        dietaryTags: input.dietaryTags,
        allergens: input.allergens,
        ...(input.modifierGroups && input.modifierGroups.length > 0
          ? {
              modifierGroups: {
                create: input.modifierGroups.map((group) => ({
                  name: group.name,
                  isRequired: group.isRequired,
                  minSelect: group.minSelect,
                  maxSelect: group.maxSelect,
                  options: {
                    create: group.options.map((opt) => ({
                      name: opt.name,
                      priceDelta: new Prisma.Decimal(opt.priceDelta),
                      isAvailable: opt.isAvailable,
                    })),
                  },
                })),
              },
            }
          : {}),
      },
      include: {
        category: { select: { id: true, name: true } },
        station: { select: { id: true, name: true } },
        modifierGroups: { include: { options: true } },
      },
    });

    await recordAuditLog(
      {
        restaurantId,
        userId: actorUserId,
        action: 'MENU_ITEM_CREATED',
        entityType: 'MenuItem',
        entityId: created.id,
        diffJson: { name: created.name, price: created.price.toFixed(2) },
      },
      tx,
    );

    return {
      ...created,
      price: Number(created.price.toFixed(2)),
    };
  });
}

export async function updateMenuItem(
  actorUserId: string,
  restaurantId: string,
  itemId: string,
  input: Partial<{
    categoryId: string;
    stationId: string | null;
    name: string;
    description: string;
    price: number | string;
    imageUrl: string | null;
    isAvailable: boolean;
    prepTimeMin: number;
    dietaryTags: string[];
    allergens: string[];
    modifierGroups: ModifierGroupInput[];
  }>,
) {
  return prisma.$transaction(async (tx) => {
    const existing = await tx.menuItem.findFirst({
      where: { id: itemId, restaurantId, deletedAt: null },
    });
    if (!existing) {
      throw new AppError(404, 'MENU_ITEM_NOT_FOUND', 'Menu item not found');
    }

    if (input.categoryId) {
      const cat = await tx.menuCategory.findFirst({
        where: { id: input.categoryId, restaurantId, deletedAt: null },
      });
      if (!cat) {
        throw new AppError(400, 'INVALID_CATEGORY', 'Selected category does not exist');
      }
    }

    if (input.stationId) {
      const station = await tx.kitchenStation.findFirst({
        where: { id: input.stationId, restaurantId },
      });
      if (!station) {
        throw new AppError(400, 'INVALID_STATION', 'Selected kitchen station does not exist');
      }
    }

    if (input.modifierGroups !== undefined) {
      await tx.modifierGroup.deleteMany({ where: { menuItemId: itemId } });
    }

    const updated = await tx.menuItem.update({
      where: { id: itemId },
      data: {
        ...(input.categoryId !== undefined ? { categoryId: input.categoryId } : {}),
        ...(input.stationId !== undefined ? { stationId: input.stationId } : {}),
        ...(input.name !== undefined ? { name: input.name } : {}),
        ...(input.description !== undefined ? { description: input.description } : {}),
        ...(input.price !== undefined ? { price: new Prisma.Decimal(input.price) } : {}),
        ...(input.imageUrl !== undefined
          ? { imageUrl: input.imageUrl ? input.imageUrl : null }
          : {}),
        ...(input.isAvailable !== undefined ? { isAvailable: input.isAvailable } : {}),
        ...(input.prepTimeMin !== undefined ? { prepTimeMin: input.prepTimeMin } : {}),
        ...(input.dietaryTags !== undefined ? { dietaryTags: input.dietaryTags } : {}),
        ...(input.allergens !== undefined ? { allergens: input.allergens } : {}),
        ...(input.modifierGroups !== undefined && input.modifierGroups.length > 0
          ? {
              modifierGroups: {
                create: input.modifierGroups.map((group) => ({
                  name: group.name,
                  isRequired: group.isRequired,
                  minSelect: group.minSelect,
                  maxSelect: group.maxSelect,
                  options: {
                    create: group.options.map((opt) => ({
                      name: opt.name,
                      priceDelta: new Prisma.Decimal(opt.priceDelta),
                      isAvailable: opt.isAvailable,
                    })),
                  },
                })),
              },
            }
          : {}),
      },
      include: {
        category: { select: { id: true, name: true } },
        station: { select: { id: true, name: true } },
        modifierGroups: { include: { options: true } },
      },
    });

    await recordAuditLog(
      {
        restaurantId,
        userId: actorUserId,
        action: 'MENU_ITEM_UPDATED',
        entityType: 'MenuItem',
        entityId: updated.id,
        diffJson: { name: updated.name, price: updated.price.toFixed(2), isAvailable: updated.isAvailable },
      },
      tx,
    );

    return {
      ...updated,
      price: Number(updated.price.toFixed(2)),
    };
  });
}

export async function deleteMenuItem(
  actorUserId: string,
  restaurantId: string,
  itemId: string,
) {
  return prisma.$transaction(async (tx) => {
    const existing = await tx.menuItem.findFirst({
      where: { id: itemId, restaurantId, deletedAt: null },
    });
    if (!existing) {
      throw new AppError(404, 'MENU_ITEM_NOT_FOUND', 'Menu item not found');
    }

    await tx.menuItem.update({
      where: { id: itemId },
      data: { deletedAt: new Date(), isAvailable: false },
    });

    await recordAuditLog(
      {
        restaurantId,
        userId: actorUserId,
        action: 'MENU_ITEM_DELETED',
        entityType: 'MenuItem',
        entityId: itemId,
        diffJson: { name: existing.name },
      },
      tx,
    );
  });
}

export { path };
