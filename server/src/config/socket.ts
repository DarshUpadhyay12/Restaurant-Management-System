import type { Server as HttpServer } from 'node:http';
import { Server, type Socket } from 'socket.io';
import { UserRole } from '@prisma/client';
import {
  SOCKET_EVENTS,
  SOCKET_NAMESPACES,
  type OrderItemRealtimePayload,
  type OrderRealtimePayload,
} from '@qrms/shared';
import { env } from './env.js';
import { prisma } from './prisma.js';
import {
  hashToken,
  verifyGuestSessionToken,
  verifyStaffAccessToken,
} from '../utils/crypto.js';
import { logger } from '../utils/logger.js';

let ioInstance: Server | null = null;

function parseCookiesHeader(rawCookieHeader: string | undefined): Record<string, string> {
  if (!rawCookieHeader) return {};
  const result: Record<string, string> = {};
  for (const part of rawCookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key) {
      result[key] = decodeURIComponent(val);
    }
  }
  return result;
}

async function authenticateStaffSocket(socket: Socket, allowedRoles: UserRole[]) {
  const rawToken =
    typeof socket.handshake.auth?.token === 'string'
      ? socket.handshake.auth.token
      : typeof socket.handshake.headers.authorization === 'string' &&
          socket.handshake.headers.authorization.startsWith('Bearer ')
        ? socket.handshake.headers.authorization.slice(7).trim()
        : '';

  if (!rawToken) {
    throw new Error('UNAUTHORIZED: Missing staff token');
  }

  const payload = verifyStaffAccessToken(rawToken);
  const user = await prisma.user.findUnique({
    where: { id: payload.sub },
    select: { id: true, restaurantId: true, role: true, isActive: true, deletedAt: true },
  });

  if (!user || !user.isActive || user.deletedAt) {
    throw new Error('UNAUTHORIZED: Staff account inactive');
  }

  if (!allowedRoles.includes(user.role)) {
    throw new Error('FORBIDDEN: Insufficient role for socket namespace');
  }

  socket.data.staff = {
    id: user.id,
    restaurantId: user.restaurantId,
    role: user.role,
  };
}

export function initSocketServer(httpServer: HttpServer): Server {
  const allowedOrigins = env.CORS_ORIGIN.split(',')
    .map((o) => o.trim())
    .filter((o) => o.length > 0 && o !== '*');

  const io = new Server(httpServer, {
    cors: {
      origin: allowedOrigins,
      credentials: true,
    },
  });

  // 1. /customer namespace — cookie-authenticated guest sessions
  const customerNs = io.of(SOCKET_NAMESPACES.CUSTOMER);
  customerNs.use(async (socket, next) => {
    try {
      const cookies = parseCookiesHeader(socket.handshake.headers.cookie);
      const authGuestToken =
        typeof socket.handshake.auth?.guestToken === 'string' &&
        socket.handshake.auth.guestToken.trim().length > 0
          ? socket.handshake.auth.guestToken.trim()
          : undefined;
      const token = cookies['guest_session'] || authGuestToken;
      if (!token) {
        next(new Error('UNAUTHORIZED: Missing guest session token'));
        return;
      }

      verifyGuestSessionToken(token);
      const guestSession = await prisma.guestSession.findUnique({
        where: { tokenHash: hashToken(token) },
        include: {
          tableSession: {
            select: {
              id: true,
              status: true,
              restaurantId: true,
              tableId: true,
              table: {
                select: {
                  status: true,
                  deletedAt: true,
                  isSelectable: true,
                  qrCodes: {
                    where: { status: 'ACTIVE' },
                    take: 1,
                    select: { id: true },
                  },
                },
              },
            },
          },
        },
      });

      if (
        !guestSession ||
        !guestSession.isActive ||
        guestSession.expiresAt < new Date() ||
        guestSession.tableSession.status === 'CLOSED'
      ) {
        next(new Error('UNAUTHORIZED: Guest session expired or closed'));
        return;
      }

      const tableMeta = guestSession.tableSession.table;
      if (
        tableMeta &&
        (tableMeta.deletedAt !== null ||
          tableMeta.status === 'OUT_OF_SERVICE' ||
          !tableMeta.isSelectable ||
          tableMeta.qrCodes.length === 0)
      ) {
        next(new Error('FORBIDDEN: Table disabled or QR revoked'));
        return;
      }

      socket.data.guest = {
        guestSessionId: guestSession.id,
        tableSessionId: guestSession.tableSessionId,
        restaurantId: guestSession.tableSession.restaurantId,
        tableId: guestSession.tableSession.tableId,
      };
      next();
    } catch (err) {
      next(new Error(err instanceof Error ? err.message : 'UNAUTHORIZED'));
    }
  });

  customerNs.on('connection', (socket) => {
    const guest = socket.data.guest as { tableSessionId: string; restaurantId: string };
    void socket.join(`table-session:${guest.tableSessionId}`);
    logger.debug({ tableSessionId: guest.tableSessionId }, 'Customer socket connected');
  });

  // 2. /kds namespace — Kitchen & supervisory staff
  const kdsNs = io.of(SOCKET_NAMESPACES.KDS);
  kdsNs.use(async (socket, next) => {
    try {
      await authenticateStaffSocket(socket, [
        UserRole.ADMIN,
        UserRole.MANAGER,
        UserRole.KITCHEN_STAFF,
        UserRole.WAITER,
      ]);
      next();
    } catch (err) {
      next(new Error(err instanceof Error ? err.message : 'UNAUTHORIZED'));
    }
  });

  kdsNs.on('connection', (socket) => {
    const staff = socket.data.staff as { id: string; restaurantId: string };
    void socket.join(`restaurant:${staff.restaurantId}:kds`);

    socket.on(SOCKET_EVENTS.KDS_SUBSCRIBE_STATION, async (stationId: unknown) => {
      if (typeof stationId !== 'string' || !stationId) return;
      const station = await prisma.kitchenStation.findFirst({
        where: { id: stationId, restaurantId: staff.restaurantId, isActive: true },
        select: { id: true },
      });
      if (!station) return;
      for (const room of socket.rooms) {
        if (room.startsWith('station:')) {
          void socket.leave(room);
        }
      }
      void socket.join(`station:${station.id}`);
    });
  });

  // 3. /admin namespace — Admin, Manager, Cashier, Waiter
  const adminNs = io.of(SOCKET_NAMESPACES.ADMIN);
  adminNs.use(async (socket, next) => {
    try {
      await authenticateStaffSocket(socket, [
        UserRole.ADMIN,
        UserRole.MANAGER,
        UserRole.CASHIER,
        UserRole.WAITER,
      ]);
      next();
    } catch (err) {
      next(new Error(err instanceof Error ? err.message : 'UNAUTHORIZED'));
    }
  });

  adminNs.on('connection', (socket) => {
    const staff = socket.data.staff as { restaurantId: string };
    void socket.join(`restaurant:${staff.restaurantId}:admin`);
  });

  ioInstance = io;
  return io;
}

export function getSocketServer(): Server | null {
  return ioInstance;
}

export function emitOrderCreated(payload: OrderRealtimePayload): void {
  if (!ioInstance) return;
  ioInstance
    .of(SOCKET_NAMESPACES.CUSTOMER)
    .to(`table-session:${payload.tableSessionId}`)
    .emit(SOCKET_EVENTS.ORDER_CREATED, payload);

  ioInstance
    .of(SOCKET_NAMESPACES.ADMIN)
    .to(`restaurant:${payload.restaurantId}:admin`)
    .emit(SOCKET_EVENTS.ORDER_CREATED, payload);

  const kdsNs = ioInstance.of(SOCKET_NAMESPACES.KDS);
  kdsNs.to(`restaurant:${payload.restaurantId}:kds`).emit(SOCKET_EVENTS.ORDER_CREATED, payload);
  for (const stationId of payload.stationIds) {
    kdsNs.to(`station:${stationId}`).emit(SOCKET_EVENTS.ORDER_CREATED, payload);
  }
}

export function emitOrderStatusUpdated(payload: OrderRealtimePayload): void {
  if (!ioInstance) return;
  const eventName =
    payload.status === 'CANCELLED'
      ? SOCKET_EVENTS.ORDER_CANCELLED
      : SOCKET_EVENTS.ORDER_STATUS_UPDATED;

  ioInstance
    .of(SOCKET_NAMESPACES.CUSTOMER)
    .to(`table-session:${payload.tableSessionId}`)
    .emit(eventName, payload);

  ioInstance
    .of(SOCKET_NAMESPACES.ADMIN)
    .to(`restaurant:${payload.restaurantId}:admin`)
    .emit(eventName, payload);

  ioInstance
    .of(SOCKET_NAMESPACES.KDS)
    .to(`restaurant:${payload.restaurantId}:kds`)
    .emit(eventName, payload);
}

export function emitOrderItemUpdated(payload: OrderItemRealtimePayload): void {
  if (!ioInstance) return;
  ioInstance
    .of(SOCKET_NAMESPACES.KDS)
    .to(`restaurant:${payload.restaurantId}:kds`)
    .emit(SOCKET_EVENTS.ORDER_ITEM_UPDATED, payload);

  ioInstance
    .of(SOCKET_NAMESPACES.ADMIN)
    .to(`restaurant:${payload.restaurantId}:admin`)
    .emit(SOCKET_EVENTS.ORDER_ITEM_UPDATED, payload);
}

export function emitBillUpdated(payload: {
  restaurantId: string;
  tableSessionId: string;
  billId: string;
  totalAmount: number;
}): void {
  if (!ioInstance) return;
  ioInstance
    .of(SOCKET_NAMESPACES.CUSTOMER)
    .to(`table-session:${payload.tableSessionId}`)
    .emit(SOCKET_EVENTS.BILL_UPDATED, payload);

  ioInstance
    .of(SOCKET_NAMESPACES.ADMIN)
    .to(`restaurant:${payload.restaurantId}:admin`)
    .emit(SOCKET_EVENTS.BILL_UPDATED, payload);
}
