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

export function useMylaporeChatState() {
  const { location } = useLocation();
  const { refreshCart } = useCart();
  const [isOpen, setIsOpen] = useState(false);
  const [isMinimized, setIsMinimized] = useState(false);
  const [isVoiceOpen, setIsVoiceOpen] = useState(false);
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
  const categoriesRef = useRef<any[]>([]);
  const recentCaseNumberRef = useRef<string | null>(null);
  const seenExecEntryIdsRef = useRef<Set<string>>(new Set());
  const lastExecTsRef = useRef<number>(0);

  const parseArrayField = useCallback((v: any): string[] => {
    if (Array.isArray(v)) return v;
    if (typeof v !== 'string' || !v) return [];
    try {
      const p = JSON.parse(v);
      return Array.isArray(p) ? p : [v];
    } catch {
      return v.split(',').map((s) => s.trim()).filter(Boolean);
    }
  }, []);

  const toMenuCards = useCallback(
    (items: any[]): MenuItemCardData[] =>
      items.slice(0, 8).map((item) => {
        const priceMinor = Math.round(Number(item.basePrice ?? 0) * 100);
        return {
          id: item.id,
          slug: item.slug,
          name: item.name,
          description: item.description,
          imageUrl: item.image || item.imageUrl || '',
          priceFormatted: `$${(priceMinor / 100).toFixed(2)}`,
          priceMinor,
          currency: 'USD',
          categoryName: item.category?.name || item.categoryName || 'Mylapore Specials',
          dietaryTags: parseArrayField(item.dietaryTags),
          spiceLevel: String(item.spiceLevel || 'MEDIUM'),
          isBlastChilled: item.isBlastChilled ?? true,
          orderCountBadge: item.orderCountBadge || undefined,
          actionPayload: {
            type: 'VIEW_ITEM_DETAIL',
            itemId: item.id,
            itemSlug: item.slug
          }
        };
      }),
    [parseArrayField]
  );

  const createExecutiveWelcomeMessages = useCallback(
    (systemText: string, caseRef?: string | null): ChatMessage[] => {
      const now = Date.now();
      return [
        {
          id: `exec-connected-${now}`,
          sender: 'system',
          senderName: 'Mylapore Support Queue',
          text: systemText,
          timestamp: new Date(now),
          executionMode: 'ENHANCED_CHAT'
        },
        {
          id: `exec-greeting-${now + 1}`,
          sender: 'executive',
          senderName: 'Mylapore Customer Support',
          text: caseRef
            ? `Vanakkam! Welcome to Mylapore Express Customer Care. Your Case ${caseRef} is linked to this chat — an executive will greet you shortly. Please feel free to share any extra details while we connect.`
            : 'Vanakkam! Welcome to Mylapore Express Customer Care. An executive from our support queue is reviewing your request and will greet you shortly.',
          timestamp: new Date(now + 1),
          executionMode: 'ENHANCED_CHAT'
        }
      ];
    },
    []
  );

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

        const initCats = data.displayBlocks?.[0]?.payload?.categories;
        if (Array.isArray(initCats)) {
          categoriesRef.current = initCats;
        }
        if (data.recentCaseNumber) {
          recentCaseNumberRef.current = data.recentCaseNumber;
        }
        // Silently prefetch menu catalog into apiCache so category clicks & dish modals render instantaneously.
        void api.getMenuItems().catch(() => {});

        const welcomeMsg: ChatMessage = {
          id: `welcome-${Date.now()}`,
          sender: 'agent',
          text: data.welcomeMessage,
          timestamp: new Date(),
          displayBlocks: data.displayBlocks
        };

        const initialMessages: ChatMessage[] = [welcomeMsg];
        if (Array.isArray(data.history) && data.history.length > 0) {
          for (const h of data.history) {
            const ts = h.createdAt ? new Date(h.createdAt) : new Date();
            if (h.userQuery) {
              initialMessages.push({
                id: `hist-u-${h.id}`,
                sender: 'user',
                text: h.userQuery,
                timestamp: ts
              });
            }
            if (h.agentText) {
              const histCase = h.agentText.match(/\b(0\d{7})\b/)?.[1];
              if (histCase) recentCaseNumberRef.current = histCase;
              initialMessages.push({
                id: `hist-a-${h.id}`,
                sender: 'agent',
                text: h.agentText,
                timestamp: ts
              });
            }
          }
        }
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

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const handleAuthChanged = () => {
      const hasJwt = Boolean(localStorage.getItem('mylapore_token'));
      if (!hasJwt) {
        clearChatSessionToken();
        setSessionToken(null);
        setSessionId(null);
        setExecutiveConversationId(null);
        setIsExecutiveMode(false);
        initAttemptedRef.current = false;
        if (isOpen) {
          void initSession();
        }
      } else if (sessionToken || getStoredChatSessionToken() || isOpen) {
        initAttemptedRef.current = false;
        void initSession();
      }
      void refreshCart();
    };
    window.addEventListener('mylapore:auth-changed', handleAuthChanged);
    return () => window.removeEventListener('mylapore:auth-changed', handleAuthChanged);
  }, [isOpen, sessionToken, initSession, refreshCart]);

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

        // Sub-millisecond instant local answers for greetings, menu browse, category & dietary chips
        const qLower = trimmed.toLowerCase();
        if (
          categoriesRef.current.length > 0 &&
          /^(?:hi|hello|hey|namaskaram|vanakkam|good\s+(?:morning|afternoon|evening)|greetings)[!.?,\s]*$/i.test(trimmed)
        ) {
          setMessages((prev) => [
            ...prev,
            {
              id: `instant-${Date.now()}`,
              sender: 'agent',
              text: 'Namaskaram! Welcome to Mylapore Express. Choose a category below or ask me about dishes, dietary options (Vegan, Jain, Gluten-Free), spice levels, orders, or live support.',
              timestamp: new Date(),
              executionMode: 'SIMPLE_MENU',
              displayBlocks: [{ type: 'category_buttons', payload: { categories: categoriesRef.current } }]
            }
          ]);
          return;
        }

        if (/^(?:thanks|thank you|thx|ok|okay|got it|cool|great|bye|goodbye)[!.?,\s]*$/i.test(trimmed)) {
          setMessages((prev) => [
            ...prev,
            {
              id: `instant-${Date.now()}`,
              sender: 'agent',
              text: 'You are most welcome! Let me know anytime if you would like dish recommendations, allergen details, or help with an order.',
              timestamp: new Date(),
              executionMode: 'SIMPLE_MENU'
            }
          ]);
          return;
        }

        if (
          categoriesRef.current.length > 0 &&
          /^(?:(?:show|browse|open|see|view)\s+(?:the\s+)?(?:menu|categories)|show\s+menu\s+categories|menu\s+categories|categories|menu)[!.?\s]*$/i.test(trimmed)
        ) {
          setMessages((prev) => [
            ...prev,
            {
              id: `instant-${Date.now()}`,
              sender: 'agent',
              text: 'Here are our menu categories. Select any category to explore our freshly blast-chilled dishes:',
              timestamp: new Date(),
              executionMode: 'SIMPLE_MENU',
              displayBlocks: [{ type: 'category_buttons', payload: { categories: categoriesRef.current } }]
            }
          ]);
          return;
        }

        const catMatch = qLower.match(/^(?:show\s+dishes\s+in|browse\s+category)\s+(.+?)[!.?\s]*$/i);
        if (catMatch && categoriesRef.current.length > 0) {
          const targetCat = catMatch[1].trim();
          const matchedCat = categoriesRef.current.find(
            (c: any) =>
              c.name?.toLowerCase() === targetCat ||
              c.slug?.toLowerCase() === targetCat ||
              c.slug?.replace(/-/g, ' ') === targetCat
          );
          if (matchedCat) {
            const allCatalog = await api.getMenuItems();
            const catItems = (allCatalog || []).filter(
              (item: any) =>
                item?.isAvailable !== false &&
                (item?.category?.slug === matchedCat.slug ||
                  item?.category?.name?.toLowerCase() === matchedCat.name?.toLowerCase())
            );
            const cards = toMenuCards(catItems);
            setMessages((prev) => [
              ...prev,
              {
                id: `instant-cat-${Date.now()}`,
                sender: 'agent',
                text: `Here are the dishes in **${matchedCat.name}**:`,
                timestamp: new Date(),
                executionMode: 'SIMPLE_MENU',
                displayBlocks: cards.length
                  ? [{ type: 'menu_item_list', payload: { items: cards, count: cards.length } }]
                  : []
              }
            ]);
            return;
          }
        }

        const dietMatch = qLower.match(/^show\s+(vegan|jain|gluten[- ]free)\s+(?:options|dishes|specials)[!.?\s]*$/i);
        if (dietMatch) {
          const rawDiet = dietMatch[1].toUpperCase().replace(/-/g, '_').replace(/\s+/g, '_');
          const allCatalog = await api.getMenuItems();
          const dietItems = (allCatalog || []).filter(
            (item: any) =>
              item?.isAvailable !== false &&
              parseArrayField(item?.dietaryTags).includes(rawDiet)
          );
          const cards = toMenuCards(dietItems);
          if (cards.length > 0) {
            setMessages((prev) => [
              ...prev,
              {
                id: `instant-diet-${Date.now()}`,
                sender: 'agent',
                text: `We found ${cards.length} dish${cards.length === 1 ? '' : 'es'} tagged **${rawDiet}**. Please check each dish's allergen information before ordering:`,
                timestamp: new Date(),
                executionMode: 'SIMPLE_MENU',
                displayBlocks: [{ type: 'menu_item_list', payload: { items: cards, count: cards.length } }]
              }
            ]);
            return;
          }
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

        const discoveredCase = turnResult.agentText?.match(/\b(0\d{7})\b/)?.[1];
        if (discoveredCase) {
          recentCaseNumberRef.current = discoveredCase;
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
          const activeCase = discoveredCase || recentCaseNumberRef.current;
          setMessages((prev) => [
            ...prev,
            ...createExecutiveWelcomeMessages(
              'Connected to Salesforce Enhanced Chat (Mylapore Support Queue). A live customer executive will join you here shortly.',
              activeCase
            )
          ]);
        }
      } catch (err: any) {
        console.error('[MylaporeChat] Turn failed:', err);
        setError(err.message || 'Apologies, failed to process your message. Please try again.');
      } finally {
        setIsLoading(false);
      }
    },
    [sessionToken, isLoading, location?.zipCode, refreshCart, isExecutiveMode, toMenuCards, parseArrayField]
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
        const resolvedCaseNumber = caseNumber || recentCaseNumberRef.current || undefined;
        const res = await chatApi.connectExecutive(currentToken, {
          reason,
          caseNumber: resolvedCaseNumber
        });
        if (res.connected) {
          setIsExecutiveMode(true);
          setExecutiveConversationId(res.conversationId);
          lastExecTsRef.current = 0;
          setMessages((prev) => [
            ...prev,
            ...createExecutiveWelcomeMessages(res.message, resolvedCaseNumber)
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
    async (categorySlug: string, categoryName: string) => {
      if (isLoading) return;
      const userMsg: ChatMessage = {
        id: `user-${Date.now()}`,
        sender: 'user',
        text: `Show dishes in ${categoryName}`,
        timestamp: new Date()
      };
      setMessages((prev) => [...prev, userMsg]);
      setIsLoading(true);
      setError(null);
      try {
        const allCatalog = await api.getMenuItems();
        const catItems = (allCatalog || []).filter(
          (item: any) =>
            item?.isAvailable !== false &&
            (item?.category?.slug === categorySlug ||
              item?.category?.name?.toLowerCase() === categoryName.toLowerCase())
        );
        const cards = toMenuCards(catItems);
        setMessages((prev) => [
          ...prev,
          {
            id: `cat-${Date.now()}`,
            sender: 'agent',
            text: `Here are the dishes in **${categoryName}**:`,
            timestamp: new Date(),
            executionMode: 'SIMPLE_MENU',
            displayBlocks: cards.length
              ? [{ type: 'menu_item_list', payload: { items: cards, count: cards.length } }]
              : []
          }
        ]);
      } catch {
        // Fallback through backend if direct catalog fetch fails
        setIsLoading(false);
        await sendMessage(`Show dishes in ${categoryName}`);
        return;
      } finally {
        setIsLoading(false);
      }
    },
    [isLoading, sendMessage, toMenuCards]
  );

  const viewItemDetail = useCallback(
    async (item: MenuItemCardData) => {
      try {
        const full: any = await api.getMenuItem(item.slug);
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
          dietaryTags: parseArrayField(full?.dietaryTags ?? item.dietaryTags),
          spiceLevel: String(full?.spiceLevel || item.spiceLevel || 'MEDIUM').replace(/_/g, ' '),
          allergens: parseArrayField(full?.allergens),
          allergensReviewed: full?.allergensReviewed ?? false,
          ingredients: parseArrayField(full?.ingredients),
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
    [parseArrayField, sendMessage]
  );

  const resetChat = useCallback(async () => {
    if (isExecutiveMode && sessionToken) {
      await chatApi.disconnectExecutive(sessionToken).catch(() => {});
    }
    initAttemptedRef.current = false;
    recentCaseNumberRef.current = null;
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

  const openVoice = useCallback(() => {
    setIsVoiceOpen(true);
    if (!sessionToken && !initInFlightRef.current) {
      void initSession();
    }
  }, [sessionToken, initSession]);

  const closeVoice = useCallback(() => {
    setIsVoiceOpen(false);
  }, []);

  return {
    isOpen,
    isMinimized,
    isVoiceOpen,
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
    openVoice,
    closeVoice,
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
