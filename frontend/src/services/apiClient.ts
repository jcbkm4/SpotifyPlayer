import axios, {
  AxiosError,
  AxiosInstance,
  InternalAxiosRequestConfig,
} from "axios";

export const API_BASE_URL =
  process.env.REACT_APP_API_BASE_URL ||
  (window.location.hostname === "localhost" ||
  window.location.hostname === "127.0.0.1"
    ? "http://127.0.0.1:8888/api"
    : "/api");

const STORAGE_KEY = "user";

export interface StoredUser {
  _id?: string;
  name?: string;
  email?: string;
  token?: string;
}

// ─── Storage ─────────────────────────────────────────────────────
/**
 * Reads the stored session.
 *
 * Guarded because a corrupt `localStorage` entry — a half-written value, or
 * anything another script left behind — used to throw during the auth
 * provider's mount effect and leave the user staring at a blank page with no
 * way to recover short of opening devtools.
 */
export const readStoredUser = (): StoredUser | null => {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;

    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") {
      window.localStorage.removeItem(STORAGE_KEY);
      return null;
    }
    return parsed as StoredUser;
  } catch {
    window.localStorage.removeItem(STORAGE_KEY);
    return null;
  }
};

export const writeStoredUser = (user: StoredUser): void => {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(user));
  } catch {
    // Private browsing or a full quota — the session simply will not persist.
  }
};

export const clearStoredUser = (): void => {
  try {
    window.localStorage.removeItem(STORAGE_KEY);
  } catch {
    /* nothing meaningful to do */
  }
};

export const getToken = (): string | null => readStoredUser()?.token ?? null;

// ─── Session expiry notification ─────────────────────────────────
type SessionExpiredHandler = () => void;
let onSessionExpired: SessionExpiredHandler | null = null;

/** Lets AuthContext clear React state when a refresh finally fails. */
export const setSessionExpiredHandler = (handler: SessionExpiredHandler | null): void => {
  onSessionExpired = handler;
};

// ─── Client ──────────────────────────────────────────────────────
export const api: AxiosInstance = axios.create({
  baseURL: API_BASE_URL,
  // Without a ceiling a stalled request leaves a spinner on screen forever.
  timeout: 15000,
});

api.interceptors.request.use((config: InternalAxiosRequestConfig) => {
  const token = getToken();
  if (token) config.headers.set("Authorization", `Bearer ${token}`);
  return config;
});

// ─── Refresh-and-retry ───────────────────────────────────────────
/**
 * Transparently renews an expired session.
 *
 * The backend has always exposed `/auth/refresh`, but nothing called it: tokens
 * simply expired and every subsequent request 401'd, which the UI rendered as
 * empty states rather than a prompt to log in again. A single refresh is shared
 * by all requests that fail concurrently, and each is retried once.
 */
let refreshPromise: Promise<string | null> | null = null;

const requestRefresh = async (): Promise<string | null> => {
  const token = getToken();
  if (!token) return null;

  try {
    const response = await axios.post<StoredUser>(
      `${API_BASE_URL}/auth/refresh`,
      {},
      {
        headers: { Authorization: `Bearer ${token}` },
        timeout: 15000,
      },
    );

    if (!response.data?.token) return null;

    writeStoredUser(response.data);
    return response.data.token;
  } catch {
    return null;
  }
};

const refreshSession = (): Promise<string | null> => {
  refreshPromise ??= requestRefresh().finally(() => {
    refreshPromise = null;
  });
  return refreshPromise;
};

interface RetriableConfig extends InternalAxiosRequestConfig {
  _retried?: boolean;
}

api.interceptors.response.use(
  (response) => response,
  async (error: AxiosError) => {
    const config = error.config as RetriableConfig | undefined;

    // Only a 401 is a session problem. A 403, a 409 (Spotify not connected) or
    // a 429 must not trigger a refresh — retrying those would just repeat them.
    if (
      error.response?.status !== 401 ||
      !config ||
      config._retried ||
      config.url?.includes("/auth/refresh")
    ) {
      return Promise.reject(error);
    }

    config._retried = true;

    const token = await refreshSession();

    if (!token) {
      clearStoredUser();
      onSessionExpired?.();
      return Promise.reject(error);
    }

    config.headers.set("Authorization", `Bearer ${token}`);
    return api.request(config);
  },
);

// ─── Error message extraction ────────────────────────────────────
/** Pulls a human-readable message out of an API error for display. */
export const errorMessage = (error: unknown, fallback = "Something went wrong"): string => {
  const axiosError = error as AxiosError<{ message?: string }>;

  if (axiosError?.code === "ECONNABORTED") {
    return "The request timed out. Please check your connection and try again.";
  }
  if (!axiosError?.response && axiosError?.request) {
    return "Could not reach the server. Please check your connection.";
  }

  return axiosError?.response?.data?.message || fallback;
};

/** True when the failure means "this user has not linked Spotify". */
export const isSpotifyDisconnected = (error: unknown): boolean => {
  const axiosError = error as AxiosError<{ code?: string }>;
  return (
    axiosError?.response?.status === 409 &&
    axiosError.response.data?.code === "SPOTIFY_NOT_CONNECTED"
  );
};

export default api;
