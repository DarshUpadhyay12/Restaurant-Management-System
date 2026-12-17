import type { OrderItemStatus, OrderStatus } from './enums.js';

export const SOCKET_NAMESPACES = {
  CUSTOMER: '/customer',
  KDS: '/kds',
  ADMIN: '/admin',
} as const;

export const SOCKET_EVENTS = {
  ORDER_CREATED: 'order:created',
  ORDER_STATUS_UPDATED: 'order:status_updated',
  ORDER_ITEM_UPDATED: 'order:item_updated',
  ORDER_CANCELLED: 'order:cancelled',
  BILL_UPDATED: 'bill:updated',
  KDS_SUBSCRIBE_STATION: 'kds:subscribe_station',
} as const;

export interface OrderRealtimePayload {
  orderId: string;
  orderNumber: string;
  restaurantId: string;
  tableId: string;
  tableLabel: string;
  tableSessionId: string;
  status: OrderStatus;
  stationIds: string[];
  updatedAt: string;
}

export interface OrderItemRealtimePayload {
  orderId: string;
  orderNumber: string;
  orderItemId: string;
  stationId: string | null;
  status: OrderItemStatus;
  orderStatus: OrderStatus;
  restaurantId: string;
  tableSessionId: string;
  updatedAt: string;
}
