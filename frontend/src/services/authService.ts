import api, {
  clearStoredUser,
  readStoredUser,
  writeStoredUser,
  getToken,
  StoredUser,
} from "./apiClient";

export interface AuthResponse extends StoredUser {
  message?: string;
}

export interface Credentials {
  email: string;
  password: string;
}

export interface SignupPayload extends Credentials {
  name: string;
}

const register = async (payload: SignupPayload): Promise<AuthResponse> => {
  const { data } = await api.post<AuthResponse>("/auth/signup", payload);
  if (data.token) writeStoredUser(data);
  return data;
};

const login = async (credentials: Credentials): Promise<AuthResponse> => {
  const { data } = await api.post<AuthResponse>("/auth/login", credentials);
  if (data.token) writeStoredUser(data);
  return data;
};

const logout = (): void => clearStoredUser();

const authService = {
  register,
  login,
  logout,
  getCurrentUser: readStoredUser,
  getToken,
};

export default authService;
