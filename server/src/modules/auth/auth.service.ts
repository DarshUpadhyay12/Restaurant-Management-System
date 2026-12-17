import bcrypt from 'bcryptjs';
import { UserRole } from '@prisma/client';
import { env } from '../../config/env.js';
import { prisma } from '../../config/prisma.js';
import { AppError } from '../../middleware/error.middleware.js';
import { recordAuditLog } from '../../utils/audit.js';
import {
  generateOpaqueToken,
  hashToken,
  signStaffAccessToken,
} from '../../utils/crypto.js';

const BCRYPT_ROUNDS = 12;

export async function loginStaff(email: string, password: string) {
  const user = await prisma.user.findUnique({
    where: { email: email.toLowerCase().trim() },
  });

  if (!user || !user.isActive || user.deletedAt) {
    throw new AppError(401, 'INVALID_CREDENTIALS', 'Invalid email or password');
  }

  const passwordMatches = await bcrypt.compare(password, user.passwordHash);
  if (!passwordMatches) {
    throw new AppError(401, 'INVALID_CREDENTIALS', 'Invalid email or password');
  }

  const accessToken = signStaffAccessToken({
    sub: user.id,
    restaurantId: user.restaurantId,
    role: user.role,
    email: user.email,
  });

  const rawRefreshToken = generateOpaqueToken();
  const refreshExpiresAt = new Date(
    Date.now() + env.JWT_REFRESH_EXPIRES_DAYS * 24 * 60 * 60 * 1000,
  );

  await prisma.staffRefreshToken.create({
    data: {
      userId: user.id,
      tokenHash: hashToken(rawRefreshToken),
      expiresAt: refreshExpiresAt,
    },
  });

  return {
    accessToken,
    rawRefreshToken,
    refreshExpiresAt,
    user: {
      id: user.id,
      restaurantId: user.restaurantId,
      name: user.name,
      email: user.email,
      role: user.role,
    },
  };
}

export async function rotateRefreshToken(rawRefreshToken: string) {
  const tokenHash = hashToken(rawRefreshToken);

  const existing = await prisma.staffRefreshToken.findUnique({
    where: { tokenHash },
    include: { user: true },
  });

  if (
    !existing ||
    existing.revokedAt !== null ||
    existing.expiresAt < new Date() ||
    !existing.user.isActive ||
    existing.user.deletedAt !== null
  ) {
    throw new AppError(401, 'INVALID_REFRESH_TOKEN', 'Refresh token is invalid or expired');
  }

  const nextRawRefreshToken = generateOpaqueToken();
  const nextExpiresAt = new Date(
    Date.now() + env.JWT_REFRESH_EXPIRES_DAYS * 24 * 60 * 60 * 1000,
  );

  await prisma.$transaction(async (tx) => {
    const updated = await tx.staffRefreshToken.updateMany({
      where: { id: existing.id, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    if (updated.count !== 1) {
      throw new AppError(401, 'TOKEN_REUSE_DETECTED', 'Refresh token was already used');
    }

    await tx.staffRefreshToken.create({
      data: {
        userId: existing.userId,
        tokenHash: hashToken(nextRawRefreshToken),
        expiresAt: nextExpiresAt,
      },
    });
  });

  const accessToken = signStaffAccessToken({
    sub: existing.user.id,
    restaurantId: existing.user.restaurantId,
    role: existing.user.role,
    email: existing.user.email,
  });

  return {
    accessToken,
    rawRefreshToken: nextRawRefreshToken,
    refreshExpiresAt: nextExpiresAt,
  };
}

export async function logoutStaff(rawRefreshToken: string | undefined): Promise<void> {
  if (!rawRefreshToken) return;
  await prisma.staffRefreshToken.updateMany({
    where: { tokenHash: hashToken(rawRefreshToken), revokedAt: null },
    data: { revokedAt: new Date() },
  });
}

export async function listStaff(restaurantId: string) {
  return prisma.user.findMany({
    where: { restaurantId, deletedAt: null },
    select: {
      id: true,
      restaurantId: true,
      name: true,
      email: true,
      role: true,
      isActive: true,
      createdAt: true,
      updatedAt: true,
    },
    orderBy: { createdAt: 'asc' },
  });
}

export async function createStaffMember(
  actorUserId: string,
  restaurantId: string,
  input: { name: string; email: string; password: string; role: UserRole },
) {
  const passwordHash = await bcrypt.hash(input.password, BCRYPT_ROUNDS);

  return prisma.$transaction(async (tx) => {
    const created = await tx.user.create({
      data: {
        restaurantId,
        name: input.name,
        email: input.email.toLowerCase().trim(),
        passwordHash,
        role: input.role,
      },
      select: {
        id: true,
        restaurantId: true,
        name: true,
        email: true,
        role: true,
        isActive: true,
        createdAt: true,
      },
    });

    await recordAuditLog(
      {
        restaurantId,
        userId: actorUserId,
        action: 'STAFF_CREATED',
        entityType: 'User',
        entityId: created.id,
        diffJson: { email: created.email, role: created.role },
      },
      tx,
    );

    return created;
  });
}

export async function updateStaffMember(
  actorUserId: string,
  restaurantId: string,
  targetUserId: string,
  input: { name?: string; role?: UserRole; isActive?: boolean },
) {
  return prisma.$transaction(async (tx) => {
    const existing = await tx.user.findFirst({
      where: { id: targetUserId, restaurantId, deletedAt: null },
    });
    if (!existing) {
      throw new AppError(404, 'STAFF_NOT_FOUND', 'Staff member not found');
    }

    const updated = await tx.user.update({
      where: { id: targetUserId },
      data: {
        ...(input.name !== undefined ? { name: input.name } : {}),
        ...(input.role !== undefined ? { role: input.role } : {}),
        ...(input.isActive !== undefined ? { isActive: input.isActive } : {}),
      },
      select: {
        id: true,
        restaurantId: true,
        name: true,
        email: true,
        role: true,
        isActive: true,
        updatedAt: true,
      },
    });

    if (input.isActive === false) {
      await tx.staffRefreshToken.updateMany({
        where: { userId: targetUserId, revokedAt: null },
        data: { revokedAt: new Date() },
      });
    }

    await recordAuditLog(
      {
        restaurantId,
        userId: actorUserId,
        action: 'STAFF_UPDATED',
        entityType: 'User',
        entityId: updated.id,
        diffJson: input,
      },
      tx,
    );

    return updated;
  });
}
