import type { UserRole } from '@prisma/client';

export interface AuthenticatedStaff {
  id: string;
  restaurantId: string;
  name: string;
  email: string;
  role: UserRole;
}

export interface AuthenticatedGuest {
  guestSessionId: string;
  tableSessionId: string;
  tableId: string;
  restaurantId: string;
}

declare global {
  namespace Express {
    interface Request {
      staff?: AuthenticatedStaff;
      guestSession?: AuthenticatedGuest;
    }
  }
}

export {};
