import { useEffect, useRef, useState } from 'react';
import { io, type Socket } from 'socket.io-client';
import { getStoredAccessToken, getStoredGuestToken, resolveApiUrl } from './api';

export type SocketNamespace = '/customer' | '/kds' | '/admin';

export function useRealtimeSocket(
  namespace: SocketNamespace,
  enabled: boolean,
  events: Record<string, (payload: unknown) => void>,
  onConnectSync?: () => void,
) {
  const [connected, setConnected] = useState(false);
  const socketRef = useRef<Socket | null>(null);
  const eventsRef = useRef(events);
  const syncRef = useRef(onConnectSync);

  eventsRef.current = events;
  syncRef.current = onConnectSync;

  useEffect(() => {
    if (!enabled) {
      setConnected(false);
      return;
    }

    const token = namespace === '/customer' ? undefined : getStoredAccessToken();
    const guestToken = namespace === '/customer' ? getStoredGuestToken() : undefined;
    if (namespace !== '/customer' && !token) {
      setConnected(false);
      return;
    }

    const socket = io(resolveApiUrl(namespace), {
      withCredentials: true,
      ...(token ? { auth: { token } } : {}),
      ...(guestToken ? { auth: { guestToken } } : {}),
      transports: ['websocket', 'polling'],
      reconnection: true,
      reconnectionDelay: 1000,
      reconnectionDelayMax: 5000,
    });

    socketRef.current = socket;

    socket.on('connect', () => {
      setConnected(true);
      syncRef.current?.();
    });

    socket.on('disconnect', () => {
      setConnected(false);
    });

    socket.on('connect_error', () => {
      setConnected(false);
    });

    const eventNames = Object.keys(eventsRef.current);
    const handlers = new Map<string, (payload: unknown) => void>();

    for (const ev of eventNames) {
      const fn = (payload: unknown) => eventsRef.current[ev]?.(payload);
      handlers.set(ev, fn);
      socket.on(ev, fn);
    }

    return () => {
      for (const [ev, fn] of handlers.entries()) {
        socket.off(ev, fn);
      }
      socket.disconnect();
      socketRef.current = null;
      setConnected(false);
    };
  }, [enabled, namespace]);

  return { connected, socket: socketRef.current };
}
