import { meResponseSchema, type User, userSchema } from "@tracelyth/shared";
import { createContext, type ReactNode, useCallback, useContext, useEffect, useState } from "react";
import { z } from "zod";
import { ApiError, api } from "@/lib/api";

type AuthState =
  | { state: "checking" }
  | { state: "signed-out" }
  | { state: "signed-in"; user: User }
  | { state: "unreachable"; error: ApiError };

type AuthContext = AuthState & {
  login: (email: string, password: string) => Promise<void>;
  signup: (email: string, password: string, inviteCode: string) => Promise<void>;
  logout: () => Promise<void>;
  retry: () => void;
};

const Context = createContext<AuthContext | null>(null);
const userResponse = z.object({ user: userSchema });

export function AuthProvider({ children }: { children: ReactNode }) {
  const [auth, setAuth] = useState<AuthState>({ state: "checking" });
  const [attempt, setAttempt] = useState(0);

  // biome-ignore lint/correctness/useExhaustiveDependencies: `attempt` re-runs the check on retry.
  useEffect(() => {
    const controller = new AbortController();
    api
      .get("/api/auth/me", meResponseSchema, controller.signal)
      .then(({ user }) => setAuth({ state: "signed-in", user }))
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        if (error instanceof ApiError && error.status === 401) setAuth({ state: "signed-out" });
        else
          setAuth({
            state: "unreachable",
            error:
              error instanceof ApiError
                ? error
                : new ApiError(0, "unknown", "Can't check your session."),
          });
      });
    return () => controller.abort();
  }, [attempt]);

  const login = useCallback(async (email: string, password: string) => {
    const { user } = await api.post("/api/auth/login", userResponse, { email, password });
    setAuth({ state: "signed-in", user });
  }, []);

  const signup = useCallback(async (email: string, password: string, inviteCode: string) => {
    const { user } = await api.post("/api/auth/signup", userResponse, {
      email,
      password,
      invite_code: inviteCode,
    });
    setAuth({ state: "signed-in", user });
  }, []);

  const logout = useCallback(async () => {
    await api.post("/api/auth/logout", z.unknown()).catch(() => undefined);
    setAuth({ state: "signed-out" });
  }, []);

  const retry = useCallback(() => {
    setAuth({ state: "checking" });
    setAttempt((n) => n + 1);
  }, []);

  return <Context value={{ ...auth, login, signup, logout, retry }}>{children}</Context>;
}

export function useAuth(): AuthContext {
  const value = useContext(Context);
  if (!value) throw new Error("useAuth must be used inside AuthProvider");
  return value;
}
