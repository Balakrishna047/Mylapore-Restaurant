'use client';

import React, { createContext, useContext } from 'react';
import { useMylaporeChatState } from '@/components/chatbot/useMylaporeChat';

export type ChatContextValue = ReturnType<typeof useMylaporeChatState>;

const ChatContext = createContext<ChatContextValue | undefined>(undefined);

export function ChatProvider({ children }: { children: React.ReactNode }) {
  const value = useMylaporeChatState();
  return <ChatContext.Provider value={value}>{children}</ChatContext.Provider>;
}

export function useChat(): ChatContextValue {
  const ctx = useContext(ChatContext);
  if (!ctx) {
    throw new Error('useChat must be used within a ChatProvider');
  }
  return ctx;
}
