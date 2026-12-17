import type { Prisma } from '@prisma/client';
import { prisma } from '../config/prisma.js';

export interface AuditInput {
  restaurantId: string;
  userId?: string | null;
  action: string;
  entityType: string;
  entityId: string;
  diffJson?: Prisma.InputJsonValue;
}

export async function recordAuditLog(
  input: AuditInput,
  tx: Prisma.TransactionClient | typeof prisma = prisma,
): Promise<void> {
  await tx.auditLog.create({
    data: {
      restaurantId: input.restaurantId,
      userId: input.userId ?? null,
      action: input.action,
      entityType: input.entityType,
      entityId: input.entityId,
      diffJson: input.diffJson,
    },
  });
}
