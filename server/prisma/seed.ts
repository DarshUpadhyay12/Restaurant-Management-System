import 'dotenv/config';
import bcrypt from 'bcryptjs';
import { Currency, PrismaClient, QrCodeStatus, UserRole } from '@prisma/client';
import {
  encryptQrToken,
  generateTableQrToken,
  hashToken,
} from '../src/utils/crypto.js';

const prisma = new PrismaClient();

const EXTRACTED_MENU_ITEMS: Array<{ name: string; imageUrl: string; price: number }> = [
  { name: 'Burger', imageUrl: '/uploads/menu/Burger.jpg', price: 200 },
  { name: 'French Fries', imageUrl: '/uploads/menu/French_Fries.jpg', price: 100 },
  { name: 'Fried Chicken', imageUrl: '/uploads/menu/Fried_Chicken.jpg', price: 400 },
  { name: 'Grilled Cheese Sandwich', imageUrl: '/uploads/menu/Grilled_Cheese_Sandwich.jpg', price: 150 },
  { name: 'Hot Dog', imageUrl: '/uploads/menu/Hot_Dog.jpg', price: 120 },
  { name: 'Noodles', imageUrl: '/uploads/menu/Noodles.jpg', price: 120 },
  { name: 'Pizza', imageUrl: '/uploads/menu/Pizza.jpg', price: 200 },
  { name: 'Sandwich', imageUrl: '/uploads/menu/Sandwich.jpg', price: 100 },
  { name: 'Shawarma', imageUrl: '/uploads/menu/Shawarma.jpg', price: 110 },
  { name: 'Tacos', imageUrl: '/uploads/menu/Tacos.jpg', price: 110 },
];

async function main() {
  const restaurantName = process.env.SEED_RESTAURANT_NAME || 'FoodForest';
  const restaurantSlug = 'spice-garden-bistro';
  const qrSlug = process.env.SEED_COMMON_QR_SLUG || 'spice-garden-dine';
  const adminEmail = (process.env.SEED_ADMIN_EMAIL || 'admin@restaurant.local').toLowerCase();
  const adminPassword = process.env.SEED_ADMIN_PASSWORD || 'ChangeMe123!';

  const restaurant = await prisma.restaurant.upsert({
    where: { slug: restaurantSlug },
    update: { name: restaurantName, currency: Currency.INR },
    create: {
      name: restaurantName,
      slug: restaurantSlug,
      currency: Currency.INR,
      taxRate: 5.0,
      serviceChargeRate: 0.0,
    },
  });

  await prisma.qrConfig.upsert({
    where: { restaurantId: restaurant.id },
    update: { publicQrCodeSlug: qrSlug },
    create: {
      restaurantId: restaurant.id,
      publicQrCodeSlug: qrSlug,
      maxGuestsPerTable: 8,
      sessionTtlMinutes: 180,
    },
  });

  const stationNames = ['Hot Kitchen', 'Grill & Tandoor', 'Beverages & Bar', 'Desserts'];
  let defaultStationId: string | null = null;
  for (const name of stationNames) {
    const station = await prisma.kitchenStation.upsert({
      where: { restaurantId_name: { restaurantId: restaurant.id, name } },
      update: {},
      create: { restaurantId: restaurant.id, name },
    });
    if (name === 'Hot Kitchen') {
      defaultStationId = station.id;
    }
  }

  let defaultCategory = await prisma.menuCategory.findFirst({
    where: { restaurantId: restaurant.id, name: 'Menu', deletedAt: null },
  });
  if (!defaultCategory) {
    defaultCategory = await prisma.menuCategory.create({
      data: {
        restaurantId: restaurant.id,
        name: 'Menu',
        sortOrder: 1,
        isVisible: true,
      },
    });
  }

  for (const dish of EXTRACTED_MENU_ITEMS) {
    const existing = await prisma.menuItem.findFirst({
      where: { restaurantId: restaurant.id, name: dish.name, deletedAt: null },
    });
    if (!existing) {
      await prisma.menuItem.create({
        data: {
          restaurantId: restaurant.id,
          categoryId: defaultCategory.id,
          stationId: defaultStationId,
          name: dish.name,
          description: '',
          price: dish.price,
          imageUrl: dish.imageUrl,
          isAvailable: true,
          prepTimeMin: 15,
          dietaryTags: [],
          allergens: [],
        },
      });
    } else {
      await prisma.menuItem.update({
        where: { id: existing.id },
        data: {
          imageUrl: dish.imageUrl,
          price: dish.price,
        },
      });
    }
  }

  const tables = [
    { label: 'Table 1', zone: 'Main Hall', capacity: 2 },
    { label: 'Table 2', zone: 'Main Hall', capacity: 4 },
    { label: 'Table 3', zone: 'Main Hall', capacity: 4 },
    { label: 'Table 4', zone: 'Window', capacity: 6 },
    { label: 'Table 5', zone: 'Window', capacity: 4 },
    { label: 'Patio 1', zone: 'Outdoor', capacity: 4 },
    { label: 'Patio 2', zone: 'Outdoor', capacity: 6 },
  ];

  for (const table of tables) {
    const savedTable = await prisma.table.upsert({
      where: { restaurantId_label: { restaurantId: restaurant.id, label: table.label } },
      update: { zone: table.zone, capacity: table.capacity, isSelectable: true },
      create: {
        restaurantId: restaurant.id,
        label: table.label,
        zone: table.zone,
        capacity: table.capacity,
        isSelectable: true,
      },
    });

    const activeQr = await prisma.tableQrCode.findFirst({
      where: { tableId: savedTable.id, status: QrCodeStatus.ACTIVE },
      select: { id: true },
    });

    if (!activeQr) {
      const rawToken = generateTableQrToken();
      await prisma.tableQrCode.create({
        data: {
          restaurantId: restaurant.id,
          tableId: savedTable.id,
          tokenHash: hashToken(rawToken),
          tokenEncrypted: encryptQrToken(rawToken, {
            restaurantId: restaurant.id,
            tableId: savedTable.id,
          }),
          status: QrCodeStatus.ACTIVE,
        },
      });
    }
  }

  const passwordHash = await bcrypt.hash(adminPassword, 12);
  await prisma.user.upsert({
    where: { email: adminEmail },
    update: {},
    create: {
      restaurantId: restaurant.id,
      name: 'Restaurant Admin',
      email: adminEmail,
      passwordHash,
      role: UserRole.ADMIN,
    },
  });

  console.log(
    `Seed complete for "${restaurant.name}" (INR, Individual Table QRs enabled, ${EXTRACTED_MENU_ITEMS.length} photo-linked menu items)`,
  );
}

main()
  .catch((err) => {
    console.error('Seed failed:', err);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
