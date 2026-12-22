export const API_BASE_URL =
  (import.meta.env.VITE_API_URL as string | undefined)?.replace(/\/+$/, '') || '';

export function resolveApiUrl(path: string): string {
  if (!path || /^https?:\/\//i.test(path) || path.startsWith('data:') || path.startsWith('blob:')) {
    return path;
  }
  return `${API_BASE_URL}${path.startsWith('/') ? path : `/${path}`}`;
}

export class ApiRequestError extends Error {
  public readonly status: number;
  public readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const ACCESS_TOKEN_KEY = 'qrms_access_token';
const STAFF_USER_KEY = 'qrms_staff_user';
const GUEST_TOKEN_KEY = 'qrms_guest_session_token';

export function getStoredGuestToken(): string | null {
  try {
    return localStorage.getItem(GUEST_TOKEN_KEY);
  } catch {
    return null;
  }
}

export function setStoredGuestToken(token: string): void {
  try {
    localStorage.setItem(GUEST_TOKEN_KEY, token);
  } catch {
    // Ignore storage quota / private mode errors
  }
}

export function clearStoredGuestToken(): void {
  try {
    localStorage.removeItem(GUEST_TOKEN_KEY);
  } catch {
    // Ignore storage errors
  }
}

export interface StaffUser {
  id: string;
  restaurantId: string;
  name: string;
  email: string;
  role: 'ADMIN' | 'MANAGER' | 'CASHIER' | 'WAITER' | 'KITCHEN_STAFF';
}

export function getStoredAccessToken(): string | null {
  return localStorage.getItem(ACCESS_TOKEN_KEY);
}

export function getStoredStaffUser(): StaffUser | null {
  const raw = localStorage.getItem(STAFF_USER_KEY);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as StaffUser;
  } catch {
    return null;
  }
}

export function setStaffAuthSession(accessToken: string, user: StaffUser): void {
  localStorage.setItem(ACCESS_TOKEN_KEY, accessToken);
  localStorage.setItem(STAFF_USER_KEY, JSON.stringify(user));
}

export function clearStaffAuthSession(): void {
  localStorage.removeItem(ACCESS_TOKEN_KEY);
  localStorage.removeItem(STAFF_USER_KEY);
}

async function refreshAccessToken(): Promise<string | null> {
  const res = await fetch(resolveApiUrl('/api/v1/auth/refresh'), {
    method: 'POST',
    credentials: 'include',
  });
  if (!res.ok) return null;
  const json = (await res.json()) as { success: boolean; data?: { accessToken: string } };
  if (json.success && json.data?.accessToken) {
    localStorage.setItem(ACCESS_TOKEN_KEY, json.data.accessToken);
    return json.data.accessToken;
  }
  return null;
}

async function fetchWithStaffAuth(
  path: string,
  options: RequestInit & { auth?: boolean; retryOn401?: boolean } = {},
): Promise<Response> {
  const { auth = false, retryOn401 = true, headers, body, ...rest } = options;

  const requestHeaders = new Headers(headers);
  if (body && !(body instanceof FormData) && !requestHeaders.has('Content-Type')) {
    requestHeaders.set('Content-Type', 'application/json');
  }

  if (auth) {
    const token = getStoredAccessToken();
    if (token) {
      requestHeaders.set('Authorization', `Bearer ${token}`);
    }
  } else {
    const guestToken = getStoredGuestToken();
    if (guestToken && !requestHeaders.has('X-Guest-Session')) {
      requestHeaders.set('X-Guest-Session', guestToken);
    }
  }

  const res = await fetch(resolveApiUrl(path), {
    ...rest,
    body,
    headers: requestHeaders,
    credentials: 'include',
  });

  if (res.status === 401 && auth && retryOn401) {
    const refreshed = await refreshAccessToken();
    if (refreshed) {
      return fetchWithStaffAuth(path, { ...options, retryOn401: false });
    }
    clearStaffAuthSession();
  }

  return res;
}

export async function apiRequest<T>(
  path: string,
  options: RequestInit & {
    auth?: boolean;
    retryOn401?: boolean;
    preserveGuestToken?: boolean;
  } = {},
): Promise<T> {
  const res = await fetchWithStaffAuth(path, options);

  const payload = (await res.json().catch(() => ({}))) as {
    success?: boolean;
    data?: T;
    error?: { code?: string; message?: string };
  };

  if (!res.ok || payload.success === false) {
    const errCode = payload.error?.code ?? 'REQUEST_FAILED';
    if (
      !options.auth &&
      !options.preserveGuestToken &&
      (errCode === 'GUEST_SESSION_REQUIRED' ||
        errCode === 'GUEST_SESSION_INVALID' ||
        errCode === 'GUEST_SESSION_EXPIRED' ||
        errCode === 'GUEST_SESSION_REVOKED' ||
        errCode === 'TABLE_UNAVAILABLE')
    ) {
      clearStoredGuestToken();
    }
    throw new ApiRequestError(
      res.status,
      errCode,
      payload.error?.message ?? `Request failed (${res.status})`,
    );
  }

  return payload.data as T;
}

export async function downloadAuthorizedFile(path: string, fallbackFilename: string): Promise<void> {
  const res = await fetchWithStaffAuth(path, { auth: true });
  if (!res.ok) {
    const errBody = (await res.json().catch(() => ({}))) as {
      error?: { code?: string; message?: string };
    };
    throw new ApiRequestError(
      res.status,
      errBody.error?.code ?? 'DOWNLOAD_FAILED',
      errBody.error?.message ?? `Download failed (${res.status})`,
    );
  }

  const disposition = res.headers.get('Content-Disposition') || '';
  const match = disposition.match(/filename="?([^";]+)"?/i);
  const filename = match?.[1] ?? fallbackFilename;

  const blob = await res.blob();
  const objectUrl = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = objectUrl;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(objectUrl);
}
