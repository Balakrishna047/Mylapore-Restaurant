'use client';

import React, { createContext, useContext, useState, useEffect, useCallback, ReactNode } from 'react';
import { api } from '@/lib/api';

interface User {
  id: string;
  email: string;
  name: string;
  phone?: string;
  role: string;
  avatarUrl?: string | null;
  authProvider?: string;
  addresses?: Array<{
    id?: string;
    street: string;
    apt?: string;
    city: string;
    state: string;
    zipCode: string;
  }>;
}

interface AuthContextType {
  user: User | null;
  token: string | null;
  isLoading: boolean;
  login: (email: string, password: string) => Promise<void>;
  loginWithGoogle: (credential: string) => Promise<void>;
  register: (data: { email: string; password: string; name: string; phone?: string }) => Promise<void>;
  logout: () => void;
  refreshUser: () => Promise<void>;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [token, setToken] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(true);

  const refreshUser = async () => {
    const savedToken = typeof window !== 'undefined' ? localStorage.getItem('mylapore_token') : null;
    if (!savedToken) {
      setUser(null);
      setToken(null);
      setIsLoading(false);
      return;
    }
    try {
      setToken(savedToken);
      const profile = await api.getMe();
      setUser(profile);
    } catch {
      localStorage.removeItem('mylapore_token');
      setUser(null);
      setToken(null);
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    refreshUser();
  }, []);

  const syncSessionAfterAuth = useCallback(async (newToken: string, newUser: User) => {
    localStorage.setItem('mylapore_token', newToken);
    setToken(newToken);
    setUser(newUser);
    try {
      const guestToken = localStorage.getItem('mylapore_session_token');
      if (guestToken && guestToken.length >= 32) {
        await api.mergeCart(guestToken).catch(() => {});
      }
    } finally {
      window.dispatchEvent(new Event('mylapore:auth-changed'));
    }
  }, []);

  const login = async (email: string, password: string) => {
    const res = await api.login({ email, password });
    await syncSessionAfterAuth(res.token, res.user);
  };

  const loginWithGoogle = useCallback(
    async (credential: string) => {
      const res = await api.googleLogin(credential);
      await syncSessionAfterAuth(res.token, res.user);
    },
    [syncSessionAfterAuth]
  );

  const register = async (data: { email: string; password: string; name: string; phone?: string }) => {
    const res = await api.register(data);
    await syncSessionAfterAuth(res.token, res.user);
  };

  const logout = () => {
    localStorage.removeItem('mylapore_token');
    setUser(null);
    setToken(null);
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new Event('mylapore:auth-changed'));
    }
  };

  return (
    <AuthContext.Provider
      value={{
        user,
        token,
        isLoading,
        login,
        loginWithGoogle,
        register,
        logout,
        refreshUser
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
}
