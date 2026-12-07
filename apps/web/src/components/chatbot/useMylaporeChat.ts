'use client';

import { useState, useEffect, useCallback, useRef } from 'react';
import { useLocation } from '@/context/LocationContext';
import { useCart } from '@/context/CartContext';
import {
  ChatMessage,
  ChatDisplayBlock,
  MenuItemCardData,
  MenuItemDetailData
} from './chat.types';
import { chatApi, clearChatSessionToken, getStoredChatSessionToken } from './chatApi';
import { api } from '@/lib/api';

export function useMylaporeChat() {
  const { location } = useLocation();
  const { refreshCart } = useCart();
  const [isOpen, setIsOpen] = useState(false);
  const [isMinimized, setIsMinimized] = useState(false);
  const [sessionToken, setSessionToken] = useState<string | null>(null);
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selectedItemDetail, setSelectedItemDetail] = useState<MenuItemDetailData | null>(null);
  const [isExecutiveMode, setIsExecutiveMode] = useState(false);
  const [isConnectingExecutive, setIsConnectingExecutive] = useState(false);
  const [executiveConversationId, setExecutiveConversationId] = useState<string | null>(null);

  const initAttemptedRef = useRef(false);
  const initInFlightRef = useRef<Promise<string | null> | null>(null);
  const seenExecEntryIdsRef = useRef<Set<string>>(new Set());
  const lastExecTsRef = useRef<number>(0);

  const initSession = useCallback(async (): Promise<string | null> => {
    if (initInFlightRef.current) {
      return initInFlightRef.current;
    }

    const promise = (async () => {
      initAttemptedRef.current = true;
      setIsLoading(true);
      setError(null);
      try {
        const outletId = location?.zipCode ? `outlet-${location.zipCode}` : 'outlet-mylapore-001';
        const data = await chatApi.initSession(outletId);
        setSessionToken(data.sessionToken);
        setSessionId(data.sessionId);

        const welcomeMsg: ChatMessage = {
          id: `welcome-${Date.now()}`,
          sender: 'agent',
          text: data.welcomeMessage,
          timestamp: new Date(),
          displayBlocks: data.displayBlocks
        };

        const initialMessages: ChatMessage[] = [welcomeMsg];
        if (data.executiveConnected && data.executiveConversationId) {
          setIsExecutiveMode(true);
          setExecutiveConversationId(data.executiveConversationId);
          initialMessages.push({
            id: `exec-resume-${Date.now()}`,
            sender: 'agent',
            text: 'Resumed your active Customer Executive chat session.',
            timestamp: new Date()
          });
        }

        setMessages(initialMessages);
        return data.sessionToken;
      } catch (err: any) {
        initAttemptedRef.current = false;
        console.error('[MylaporeChat] Failed to initialize chat session:', err);
        setError('Unable to connect to the restaurant concierge. Please check your connection.');
        return null;
      } finally {
        initInFlightRef.current = null;
        setIsLoading(false);
      }
    })();

    initInFlightRef.current = promise;
    return promise;
  }, [location?.zipCode]);

  const prewarmSession = useCallback(() => {
    if (sessionToken || initAttemptedRef.current || initInFlightRef.current) return;
    void initSession();
  }, [sessionToken, initSession]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    if (!getStoredChatSessionToken() || sessionToken || initAttemptedRef.current) return;
    const timer = setTimeout(() => {
      if (!sessionToken && !initAttemptedRef.current && !initInFlightRef.current) {
        void initSession();
      }
    }, 900);
    return () => clearTimeout(timer);
  }, [sessionToken, initSession]);

  const openChat = useCallback(() => {
    setIsOpen(true);
    setIsMinimized(false);
    if (!sessionToken && !initInFlightRef.current) {
      void initSession();
    }
  }, [sessionToken, initSession]);

  const closeChat = useCallback(() => {
    setIsOpen(false);
  }, []);

  const toggleMinimize = useCallback(() => {
    setIsMinimized((prev) => !prev);
  }, []);

  const sendMessage = useCallback(
    async (text: string) => {
      const trimmed = text.trim();
      if (!trimmed || isLoading) return;

      const userMsg: ChatMessage = {
        id: `user-${Date.now()}`,
        sender: 'user',
        text: trimmed,
        timestamp: new Date()
      };

      setMessages((prev) => [...prev, userMsg]);
      setIsLoading(true);
      setError(null);

      try {
        let currentToken = sessionToken;
        const outletId = location?.zipCode ? `outlet-${location.zipCode}` : 'outlet-mylapore-001';

        if (!currentToken) {
          const sessionData = await chatApi.initSession(outletId);
          currentToken = sessionData.sessionToken;
          setSessionToken(currentToken);
          setSessionId(sessionData.sessionId);
        }

        if (isExecutiveMode) {
          const execSend = await chatApi.sendExecutiveMessage(trimmed, currentToken);
          if (execSend.entryId) {
            seenExecEntryIdsRef.current.add(execSend.entryId);
          }
          return;
        }

        const streamId = `stream-${Date.now()}`;
        let streamBubbleAdded = false;
        const handleStreamDelta = (delta: string) => {
          if (!delta) return;
          if (!streamBubbleAdded) {
            streamBubbleAdded = true;
            setMessages((prev) => [
              ...prev,
              {
                id: streamId,
                sender: 'agent',
                text: delta,
                timestamp: new Date(),
                executionMode: 'AGENTFORCE',
                isStreaming: true
              }
            ]);
          } else {
            setMessages((prev) =>
              prev.map((m) => (m.id === streamId ? { ...m, text: `${m.text}${delta}` } : m))
            );
          }
        };

        let turnResult;
        try {
          turnResult = await chatApi.sendTurnStream(trimmed, currentToken, {
            onChunk: handleStreamDelta
          });
        } catch (turnErr: any) {
          // Self-healing: if session expired, not found, or invalid token, re-initialize automatically
          const errMsg = turnErr?.message || '';
          if (
            errMsg.includes('not found') ||
            errMsg.includes('404') ||
            errMsg.includes('initialize a new session') ||
            errMsg.includes('Missing required x-chat-session-token')
          ) {
            console.warn('[MylaporeChat] Stale/invalid session detected. Auto-recovering fresh session...');
            clearChatSessionToken();
            const recoveryData = await chatApi.initSession(outletId);
            currentToken = recoveryData.sessionToken;
            setSessionToken(currentToken);
            setSessionId(recoveryData.sessionId);
            // Retry user turn with recovered session
            turnResult = await chatApi.sendTurnStream(trimmed, currentToken, {
              onChunk: handleStreamDelta
            });
          } else {
            if (streamBubbleAdded) {
              setMessages((prev) => prev.filter((m) => m.id !== streamId));
            }
            throw turnErr;
          }
        }

        const agentMsg: ChatMessage = {
          id: turnResult.turnId,
          sender: 'agent',
          text: turnResult.agentText,
          timestamp: new Date(),
          // Unknown mode is reported as rules, never as AI.
          executionMode: turnResult.executionMode || 'SIMPLE_MENU',
          agentProof: turnResult.agentProof,
          displayBlocks: turnResult.displayBlocks,
          isStreaming: false
        };

        if (streamBubbleAdded) {
          setMessages((prev) => prev.map((m) => (m.id === streamId ? agentMsg : m)));
        } else {
          setMessages((prev) => [...prev, agentMsg]);
        }
        // Keep header badge and Cart drawer synchronized with backend cart mutations done by the agent.
        void refreshCart();

        if (turnResult.executiveConnected && turnResult.executiveConversationId) {
          setIsExecutiveMode(true);
          setExecutiveConversationId(turnResult.executiveConversationId);
          lastExecTsRef.current = 0;
          setMessages((prev) => [
            ...prev,
            {
              id: `exec-connected-${Date.now()}`,
              sender: 'system',
              senderName: 'Mylapore Support Queue',
              text: 'Connected to Salesforce Enhanced Chat (Mylapore Support Queue). A live customer executive will join you here shortly.',
              timestamp: new Date(),
              executionMode: 'ENHANCED_CHAT'
            }
          ]);
        }
      } catch (err: any) {
        console.error('[MylaporeChat] Turn failed:', err);
        setError(err.message || 'Apologies, failed to process your message. Please try again.');
      } finally {
        setIsLoading(false);
      }
    },
    [sessionToken, isLoading, location?.zipCode, refreshCart, isExecutiveMode]
  );

  const connectExecutive = useCallback(
    async (reason?: string, caseNumber?: string) => {
      if (isConnectingExecutive || isExecutiveMode) return;
      setIsConnectingExecutive(true);
      setError(null);
      try {
        let currentToken = sessionToken;
        const outletId = location?.zipCode ? `outlet-${location.zipCode}` : 'outlet-mylapore-001';
        if (!currentToken) {
          const sessionData = await chatApi.initSession(outletId);
          currentToken = sessionData.sessionToken;
          setSessionToken(currentToken);
          setSessionId(sessionData.sessionId);
        }
        const res = await chatApi.connectExecutive(currentToken, { reason, caseNumber });
        if (res.connected) {
          setIsExecutiveMode(true);
          setExecutiveConversationId(res.conversationId);
          lastExecTsRef.current = 0;
          setMessages((prev) => [
            ...prev,
            {
              id: `exec-join-${Date.now()}`,
              sender: 'system',
              senderName: 'Mylapore Support Queue',
              text: res.message,
              timestamp: new Date(),
              executionMode: 'ENHANCED_CHAT'
            }
          ]);
        } else {
          setError(res.message);
        }
      } catch (err: any) {
        setError(err?.message || 'Unable to connect to a customer executive right now.');
      } finally {
        setIsConnectingExecutive(false);
      }
    },
    [isConnectingExecutive, isExecutiveMode, sessionToken, location?.zipCode]
  );

  const disconnectExecutive = useCallback(async () => {
    if (sessionToken) {
      await chatApi.disconnectExecutive(sessionToken).catch(() => {});
    }
    setIsExecutiveMode(false);
    setExecutiveConversationId(null);
    seenExecEntryIdsRef.current.clear();
    setMessages((prev) => [
      ...prev,
      {
        id: `exec-end-${Date.now()}`,
        sender: 'system',
        senderName: 'Mylapore Concierge',
        text: 'Ended live executive chat and returned to Mylapore Concierge AI.',
        timestamp: new Date(),
        executionMode: 'AGENTFORCE'
      }
    ]);
  }, [sessionToken]);

  useEffect(() => {
    if (!isExecutiveMode || !sessionToken) return;
    let cancelled = false;
    const poll = async () => {
      try {
        const res = await chatApi.getExecutiveMessages(sessionToken, lastExecTsRef.current);
        if (cancelled) return;
        if (!res.connected) {
          setIsExecutiveMode(false);
          setExecutiveConversationId(null);
          seenExecEntryIdsRef.current.clear();
          setMessages((prev) => [
            ...prev,
            {
              id: `exec-closed-${Date.now()}`,
              sender: 'system',
              senderName: 'Mylapore Concierge',
              text: 'Live executive chat session concluded. Returned to Mylapore Concierge AI.',
              timestamp: new Date(),
              executionMode: 'AGENTFORCE'
            }
          ]);
          return;
        }
        const fresh = (res.entries || []).filter((entry) => {
          if (seenExecEntryIdsRef.current.has(entry.id)) return false;
          if (entry.senderRole === 'CUSTOMER') return false;
          return true;
        });
        if (fresh.length > 0) {
          for (const e of fresh) {
            seenExecEntryIdsRef.current.add(e.id);
            if (e.timestamp > lastExecTsRef.current) lastExecTsRef.current = e.timestamp;
          }
          setMessages((prev) => [
            ...prev,
            ...fresh.map((e) => ({
              id: `miaw-${e.id}`,
              sender: (e.senderRole === 'EXECUTIVE' ? 'executive' : 'system') as 'executive' | 'system',
              senderName: e.senderName,
              text: e.text,
              timestamp: new Date(e.timestamp || Date.now()),
              executionMode: 'ENHANCED_CHAT' as const
            }))
          ]);
        }
      } catch {
        /* retry on next poll */
      }
    };
    const timer = setInterval(poll, 2500);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [isExecutiveMode, sessionToken]);

  const selectCategory = useCallback(
    (categorySlug: string, categoryName: string) => {
      sendMessage(`Show dishes in ${categoryName}`);
    },
    [sendMessage]
  );

  const viewItemDetail = useCallback(
    async (item: MenuItemCardData) => {
      try {
        const full: any = await api.getMenuItem(item.slug);
        const parseArr = (v: any): string[] => {
          if (Array.isArray(v)) return v;
          if (typeof v !== 'string' || !v) return [];
          try {
            const p = JSON.parse(v);
            return Array.isArray(p) ? p : [v];
          } catch {
            return v.split(',').map((s) => s.trim()).filter(Boolean);
          }
        };
        setSelectedItemDetail({
          id: full?.id || item.id,
          slug: full?.slug || item.slug,
          name: full?.name || item.name,
          description: full?.description || item.description,
          imageUrl: full?.image || item.imageUrl,
          priceFormatted: item.priceFormatted,
          priceMinor: item.priceMinor,
          currency: item.currency || 'USD',
          categoryName: full?.category?.name || item.categoryName,
          dietaryTags: parseArr(full?.dietaryTags ?? item.dietaryTags),
          spiceLevel: full?.spiceLevel || item.spiceLevel,
          allergens: parseArr(full?.allergens),
          allergensReviewed: full?.allergensReviewed ?? false,
          ingredients: parseArr(full?.ingredients),
          nutritionServing: full?.nutritionServing || 'Traditional single-pack portion',
          reheatingInstructions:
            full?.reheatingInstructions ||
            'Remove blast-chilled seal and warm thoroughly on stovetop or microwave before serving.',
          isBlastChilled: full?.isBlastChilled ?? item.isBlastChilled
        });
      } catch {
        sendMessage(`Tell me details about ${item.name}`);
      }
    },
    [sendMessage]
  );

  const resetChat = useCallback(async () => {
    if (isExecutiveMode && sessionToken) {
      await chatApi.disconnectExecutive(sessionToken).catch(() => {});
    }
    initAttemptedRef.current = false;
    setIsExecutiveMode(false);
    setExecutiveConversationId(null);
    seenExecEntryIdsRef.current.clear();
    lastExecTsRef.current = 0;
    clearChatSessionToken();
    setSessionToken(null);
    setSessionId(null);
    setMessages([]);
    setError(null);
    setSelectedItemDetail(null);
    await initSession();
  }, [initSession, isExecutiveMode, sessionToken]);

  return {
    isOpen,
    isMinimized,
    sessionToken,
    sessionId,
    messages,
    isLoading,
    error,
    selectedItemDetail,
    isExecutiveMode,
    isConnectingExecutive,
    executiveConversationId,
    openChat,
    closeChat,
    toggleMinimize,
    sendMessage,
    selectCategory,
    viewItemDetail,
    setSelectedItemDetail,
    connectExecutive,
    disconnectExecutive,
    resetChat,
    prewarmSession
  };
}
