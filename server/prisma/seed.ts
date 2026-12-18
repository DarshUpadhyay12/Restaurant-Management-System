import bcrypt from 'bcryptjs';
import dotenv from 'dotenv';
import { Currency, PrismaClient, QrCodeStatus, UserRole } from '@prisma/client';

// Load local server/.env only when DATABASE_URL is not already provided by the shell.
// This prevents local development secrets or localhost URLs from leaking into a production shell run.
if (!process.env.DATABASE_URL) {
  dotenv.config();
}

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

const DEFAULT_TABLES: Array<{ label: string; zone: string; capacity: number }> = [
  { label: 'Table 1', zone: 'Main Hall', capacity: 2 },
  { label: 'Table 2', zone: 'Main Hall', capacity: 4 },
  { label: 'Table 3', zone: 'Main Hall', capacity: 4 },
  { label: 'Table 4', zone: 'Window', capacity: 6 },
  { label: 'Table 5', zone: 'Window', capacity: 4 },
  { label: 'Patio 1', zone: 'Outdoor', capacity: 4 },
  { label: 'Patio 2', zone: 'Outdoor', capacity: 6 },
];

const STATION_NAMES = ['Hot Kitchen', 'Grill & Tandoor', 'Beverages & Bar', 'Desserts'];

function validateSeedEnvironment() {
  const requiredSecrets: Array<{ name: string; minLength: number }> = [
    { name: 'DATABASE_URL', minLength: 10 },
    { name: 'GUEST_SESSION_SECRET', minLength: 32 },
    { name: 'JWT_ACCESS_SECRET', minLength: 32 },
    { name: 'JWT_REFRESH_SECRET', minLength: 32 },
  ];

  const missingOrWeak: string[] = [];
  for (const item of requiredSecrets) {
    const val = process.env[item.name]?.trim() || '';
    if (!val || val.length < item.minLength || val.startsWith('replace-with-')) {
      missingOrWeak.push(`${item.name} (min ${item.minLength} chars)`);
    }
  }

  if (missingOrWeak.length > 0) {
    throw new Error(
      `Missing or invalid required environment variable(s): ${missingOrWeak.join(', ')}`,
    );
  }

  let parsedDbUrl: URL;
  try {
    parsedDbUrl = new URL(process.env.DATABASE_URL!);
  } catch {
    throw new Error('DATABASE_URL is not a valid PostgreSQL connection URL.');
  }

  const dbHost = parsedDbUrl.hostname;
  const isLocalHost = dbHost === 'localhost' || dbHost === '127.0.0.1';
  const expectedHost = process.env.SEED_EXPECTED_DB_HOST?.trim();

  if (expectedHost && dbHost !== expectedHost) {
    throw new Error(
      `Database host safety check failed: connected host "${dbHost}" does not match SEED_EXPECTED_DB_HOST "${expectedHost}".`,
    );
  }

  if (!isLocalHost && !dbHost.endsWith('.neon.tech') && !expectedHost) {
    throw new Error(
      `Production safety check failed: non-local database host "${dbHost}" is not a ".neon.tech" host. Set SEED_EXPECTED_DB_HOST="${dbHost}" to confirm intentional execution.`,
    );
  }

  const restaurantName = (process.env.SEED_RESTAURANT_NAME || 'FoodForest').trim();
  const restaurantSlug = (process.env.SEED_RESTAURANT_SLUG || 'foodforest').trim().toLowerCase();
  const qrSlug = (process.env.SEED_COMMON_QR_SLUG || 'spice-garden-dine').trim();
  const adminEmail = (process.env.SEED_ADMIN_EMAIL || 'admin@restaurant.local').trim().toLowerCase();
  const adminPassword = process.env.SEED_ADMIN_PASSWORD || 'ChangeMe123!';

  if (!isLocalHost && (!process.env.SEED_ADMIN_EMAIL || adminPassword === 'ChangeMe123!')) {
    throw new Error(
      'Production safety check failed: explicit SEED_ADMIN_EMAIL and a non-default SEED_ADMIN_PASSWORD are required for remote databases.',
    );
  }

  if (adminPassword.length < 8) {
    throw new Error('SEED_ADMIN_PASSWORD must be at least 8 characters long.');
  }

  return {
    dbHost,
    restaurantName,
    restaurantSlug,
    qrSlug,
    adminEmail,
    adminPassword,
  };
}

async function main() {
  const cfg = validateSeedEnvironment();
  console.log(
    `Verified environment for seed -> Target DB host: ${cfg.dbHost} | Restaurant: "${cfg.restaurantName}" | Admin: ${cfg.adminEmail}`,
  );

  // Import after env validation so env.ts parses validated shell/dotenv configuration cleanly.
  const { encryptQrToken, generateTableQrToken, hashToken } = await import(
    '../src/utils/crypto.js'
  );

  const prisma = new PrismaClient();
  try {
    const passwordHash = await bcrypt.hash(cfg.adminPassword, 12);

    const summary = await prisma.$transaction(
      async (tx) => {
        let createdRestaurant = false;
        const existingRestaurants = await tx.restaurant.findMany({
          orderBy: { createdAt: 'asc' },
          take: 2,
        });

        if (existingRestaurants.length > 1) {
          throw new Error(
            'Multiple restaurants found in database. Aborting seed to avoid selecting an arbitrary restaurant.',
          );
        }

        let restaurant = existingRestaurants[0] ?? null;

        if (!restaurant) {
          restaurant = await tx.restaurant.create({
            data: {
              name: cfg.restaurantName,
              slug: cfg.restaurantSlug,
              currency: Currency.INR,
              taxRate: 5.0,
              serviceChargeRate: 0.0,
              isActive: true,
            },
          });
          createdRestaurant = true;
        }

        const existingQrConfig = await tx.qrConfig.findUnique({
          where: { restaurantId: restaurant.id },
        });
        if (!existingQrConfig) {
          await tx.qrConfig.create({
            data: {
              restaurantId: restaurant.id,
              publicQrCodeSlug: cfg.qrSlug,
              maxGuestsPerTable: 8,
              sessionTtlMinutes: 180,
            },
          });
        }

        let defaultStationId: string | null = null;
        for (const name of STATION_NAMES) {
          const station = await tx.kitchenStation.upsert({
            where: { restaurantId_name: { restaurantId: restaurant.id, name } },
            update: {},
            create: { restaurantId: restaurant.id, name },
          });
          if (name === 'Hot Kitchen') {
            defaultStationId = station.id;
          }
        }

        let defaultCategory = await tx.menuCategory.findFirst({
          where: { restaurantId: restaurant.id, name: 'Menu' },
        });
        if (!defaultCategory) {
          defaultCategory = await tx.menuCategory.create({
            data: {
              restaurantId: restaurant.id,
              name: 'Menu',
              sortOrder: 1,
              isVisible: true,
            },
          });
        }

        let createdItems = 0;
        for (const dish of EXTRACTED_MENU_ITEMS) {
          const existingItem = await tx.menuItem.findFirst({
            where: { restaurantId: restaurant.id, name: dish.name },
          });
          if (!existingItem) {
            await tx.menuItem.create({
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
            createdItems += 1;
          }
        }

        let createdTables = 0;
        let createdQrCodes = 0;
        const tablesWithOnlyRevokedQr: string[] = [];
        const deletedTablesSkipped: string[] = [];

        for (const table of DEFAULT_TABLES) {
          let savedTable = await tx.table.findUnique({
            where: { restaurantId_label: { restaurantId: restaurant.id, label: table.label } },
          });

          if (!savedTable) {
            savedTable = await tx.table.create({
              data: {
                restaurantId: restaurant.id,
                label: table.label,
                zone: table.zone,
                capacity: table.capacity,
                isSelectable: true,
              },
            });
            createdTables += 1;
          }

          if (savedTable.deletedAt) {
            deletedTablesSkipped.push(savedTable.label);
            continue;
          }

          // Issue an initial QR only if this table has never had a QR record.
          // If it already has REVOKED QR(s) and zero ACTIVE QRs, never reactivate old tokens;
          // instead flag it clearly for Admin -> QR & Tables -> Generate QR recovery.
          const [totalQrCount, activeQrCount] = await Promise.all([
            tx.tableQrCode.count({
              where: { restaurantId: restaurant.id, tableId: savedTable.id },
            }),
            tx.tableQrCode.count({
              where: {
                restaurantId: restaurant.id,
                tableId: savedTable.id,
                status: QrCodeStatus.ACTIVE,
              },
            }),
          ]);

          if (totalQrCount === 0) {
            const rawToken = generateTableQrToken();
            await tx.tableQrCode.create({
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
            createdQrCodes += 1;
          } else if (activeQrCount === 0) {
            tablesWithOnlyRevokedQr.push(savedTable.label);
          }
        }

        let createdAdmin = false;
        let adminWarning: string | null = null;
        const existingAdmin = await tx.user.findUnique({
          where: { email: cfg.adminEmail },
        });
        if (!existingAdmin) {
          await tx.user.create({
            data: {
              restaurantId: restaurant.id,
              name: 'Restaurant Admin',
              email: cfg.adminEmail,
              passwordHash,
              role: UserRole.ADMIN,
              isActive: true,
            },
          });
          createdAdmin = true;
        } else if (existingAdmin.restaurantId !== restaurant.id) {
          throw new Error(
            `Admin email "${cfg.adminEmail}" already belongs to a different restaurant. Aborting seed.`,
          );
        } else if (existingAdmin.deletedAt || !existingAdmin.isActive) {
          adminWarning = `Existing admin "${cfg.adminEmail}" is inactive or soft-deleted and was not modified.`;
        }

        return {
          restaurantName: restaurant.name,
          currency: restaurant.currency,
          isActive: restaurant.isActive,
          createdRestaurant,
          createdItems,
          createdTables,
          createdQrCodes,
          createdAdmin,
          tablesWithOnlyRevokedQr,
          deletedTablesSkipped,
          adminWarning,
        };
      },
      { maxWait: 10000, timeout: 30000 },
    );

    console.log(
      `Seed complete for "${summary.restaurantName}" (${summary.currency}, active=${summary.isActive}) -> created: restaurant=${summary.createdRestaurant}, menuItems=${summary.createdItems}, tables=${summary.createdTables}, tableQRs=${summary.createdQrCodes}, admin=${summary.createdAdmin}`,
    );

    if (summary.tablesWithOnlyRevokedQr.length > 0) {
      console.warn(
        `WARNING: Table(s) [${summary.tablesWithOnlyRevokedQr.join(', ')}] have only REVOKED QR code(s) and zero ACTIVE QR codes. Revoked tokens were NOT reactivated. Use Admin -> QR & Tables -> Generate QR to issue fresh token(s).`,
      );
    }

    if (summary.deletedTablesSkipped.length > 0) {
      console.warn(
        `INFO: Soft-deleted table(s) [${summary.deletedTablesSkipped.join(', ')}] were preserved as deleted and skipped.`,
      );
    }

    if (summary.adminWarning) {
      console.warn(`WARNING: ${summary.adminWarning}`);
    }
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error('Seed failed:', err instanceof Error ? err.message : err);
  process.exit(1);
});
