import crypto from 'node:crypto';
import jwt, { type SignOptions } from 'jsonwebtoken';
import { UserRole } from '@prisma/client';
import { env } from '../config/env.js';

export interface StaffAccessPayload {
  sub: string;
  restaurantId: string;
  role: UserRole;
  email: string;
  type: 'staff_access';
}

export interface GuestSessionPayload {
  guestSessionId: string;
  tableSessionId: string;
  tableId: string;
  restaurantId: string;
  type: 'guest_session';
}

export function hashToken(rawToken: string): string {
  return crypto.createHash('sha256').update(rawToken).digest('hex');
}

export function hashMetadata(value: string | undefined): string | null {
  if (!value) return null;
  return crypto.createHash('sha256').update(value).digest('hex').slice(0, 32);
}

export function generateOpaqueToken(): string {
  return crypto.randomBytes(48).toString('hex');
}

export function generateTableQrToken(): string {
  return crypto.randomBytes(24).toString('base64url');
}

function deriveQrEncryptionKey(): Buffer {
  const derived = crypto.hkdfSync(
    'sha256',
    Buffer.from(env.GUEST_SESSION_SECRET, 'utf8'),
    Buffer.from('qrms-table-qr-salt-v1', 'utf8'),
    Buffer.from('qrms-table-qr-aes256gcm-v1', 'utf8'),
    32,
  );
  return Buffer.from(derived);
}

export function encryptQrToken(
  rawToken: string,
  context: { restaurantId: string; tableId: string },
): string {
  const key = deriveQrEncryptionKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(`${context.restaurantId}:${context.tableId}`, 'utf8'));
  const encrypted = Buffer.concat([cipher.update(rawToken, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1:${iv.toString('base64url')}:${encrypted.toString('base64url')}:${tag.toString('base64url')}`;
}

export function decryptQrToken(
  payload: string,
  context: { restaurantId: string; tableId: string },
): string {
  const parts = payload.split(':');
  const [version, ivB64, dataB64, tagB64] = parts;
  if (parts.length !== 4 || version !== 'v1' || !ivB64 || !dataB64 || !tagB64) {
    throw new Error('Unsupported encrypted QR token payload');
  }
  const key = deriveQrEncryptionKey();
  const decipher = crypto.createDecipheriv(
    'aes-256-gcm',
    key,
    Buffer.from(ivB64, 'base64url'),
  );
  decipher.setAAD(Buffer.from(`${context.restaurantId}:${context.tableId}`, 'utf8'));
  decipher.setAuthTag(Buffer.from(tagB64, 'base64url'));
  const decrypted = Buffer.concat([
    decipher.update(Buffer.from(dataB64, 'base64url')),
    decipher.final(),
  ]);
  return decrypted.toString('utf8');
}

export function signStaffAccessToken(payload: Omit<StaffAccessPayload, 'type'>): string {
  const options: SignOptions = {
    expiresIn: env.JWT_ACCESS_EXPIRES_IN as SignOptions['expiresIn'],
  };
  return jwt.sign({ ...payload, type: 'staff_access' }, env.JWT_ACCESS_SECRET, options);
}

export function verifyStaffAccessToken(token: string): StaffAccessPayload {
  const decoded = jwt.verify(token, env.JWT_ACCESS_SECRET) as StaffAccessPayload;
  if (decoded.type !== 'staff_access' || !decoded.sub || !decoded.role) {
    throw new Error('Invalid staff token payload');
  }
  return decoded;
}

export function signGuestSessionToken(
  payload: Omit<GuestSessionPayload, 'type'>,
  expiresInMinutes: number,
): string {
  return jwt.sign({ ...payload, type: 'guest_session' }, env.GUEST_SESSION_SECRET, {
    expiresIn: `${expiresInMinutes}m`,
  });
}

export function verifyGuestSessionToken(token: string): GuestSessionPayload {
  const decoded = jwt.verify(token, env.GUEST_SESSION_SECRET) as GuestSessionPayload;
  if (decoded.type !== 'guest_session' || !decoded.guestSessionId || !decoded.tableId) {
    throw new Error('Invalid guest session token payload');
  }
  return decoded;
}
