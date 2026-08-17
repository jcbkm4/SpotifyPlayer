import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  ReactNode,
} from "react";
import authService, { Credentials, SignupPayload } from "../services/authService";
import { setSessionExpiredHandler, StoredUser } from "../services/apiClient";

interface AuthContextType {
  user: StoredUser | null;
  isLoading: boolean;
  login: (credentials: Credentials) => Promise<void>;
  register: (payload: SignupPayload) => Promise<void>;
  logout: () => void;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

export const AuthProvider: React.FC<{ children: ReactNode }> = ({ children }) => {
  const [user, setUser] = useState<StoredUser | null>(null);
  const [isLoading, setIsLoading] = useState(true);

  useEffect(() => {
    // `getCurrentUser` no longer throws on corrupt storage, so a bad value
    // clears itself instead of breaking the whole app on mount.
    setUser(authService.getCurrentUser());
    setIsLoading(false);
  }, []);

  const logout = useCallback(() => {
    authService.logout();
    setUser(null);
  }, []);

  // When the api client exhausts its refresh attempt it reports here, so React
  // state matches storage and the router redirects to login immediately rather
  // than leaving the UI rendering empty data for an unauthenticated session.
  useEffect(() => {
    setSessionExpiredHandler(() => setUser(null));
    return () => setSessionExpiredHandler(null);
  }, []);

  const login = useCallback(async (credentials: Credentials) => {
    setUser(await authService.login(credentials));
  }, []);

  const register = useCallback(async (payload: SignupPayload) => {
    setUser(await authService.register(payload));
  }, []);

  const value = useMemo(
    () => ({ user, isLoading, login, register, logout }),
    [user, isLoading, login, register, logout],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
};

export const useAuth = (): AuthContextType => {
  const context = useContext(AuthContext);
  if (!context) throw new Error("useAuth must be used within an AuthProvider");
  return context;
};
