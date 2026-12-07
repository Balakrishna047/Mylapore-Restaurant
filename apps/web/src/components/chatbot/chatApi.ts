import { ChatDisplayBlock, CategoryButton, MenuItemCardData, MenuItemDetailData } from './chat.types';
import { getOrCreateGuestSessionToken } from '@/lib/api';

const CHAT_SESSION_KEY = 'mylapore_chat_session_token';
const FALLBACK_API = process.env.NEXT_PUBLIC_API_URL || 'https://mylapore-express-api.onrender.com/api/v1';
const TURN_REQUEST_TIMEOUT_MS = 30_000;

function getApiBases(): string[] {
  if (typeof window === 'undefined') {
    return [FALLBACK_API];
  }
  return ['/api/v1', FALLBACK_API];
}

export function getStoredChatSessionToken(): string | null {
  if (typeof window === 'undefined') return null;
  return sessionStorage.getItem(CHAT_SESSION_KEY) || localStorage.getItem(CHAT_SESSION_KEY);
}

export function storeChatSessionToken(token: string) {
  if (typeof window === 'undefined') return;
  sessionStorage.setItem(CHAT_SESSION_KEY, token);
  localStorage.setItem(CHAT_SESSION_KEY, token);
}

export function clearChatSessionToken() {
  if (typeof window === 'undefined') return;
  sessionStorage.removeItem(CHAT_SESSION_KEY);
  localStorage.removeItem(CHAT_SESSION_KEY);
}

class HttpStatusError extends Error {
  constructor(message: string, public readonly status: number) {
    super(message);
  }
}

async function requestWithRetry<T>(endpoint: string, options: RequestInit = {}, retries = 2): Promise<T> {
  const bases = getApiBases();
  let lastError: any = null;

  for (const base of bases) {
    const url = `${base}${endpoint}`;
    for (let attempt = 0; attempt <= retries; attempt++) {
      try {
        const res = await fetch(url, {
          ...options,
          headers: {
            'Content-Type': 'application/json',
            ...(options.headers || {})
          }
        });

        if (res.status === 423) {
          throw new HttpStatusError('A turn is already processing. Please wait.', 423);
        }

        if (!res.ok) {
          const errBody = await res.json().catch(() => ({}));
          throw new HttpStatusError(errBody.message || `API error: ${res.status} ${res.statusText}`, res.status);
        }

        return await res.json();
      } catch (err: any) {
        lastError = err;
        // Never retry client errors (4xx) or explicit lock conflicts.
        if (err instanceof HttpStatusError && err.status >= 400 && err.status < 500) {
          throw err;
        }
        if (err.message?.includes('already processing')) {
          throw err;
        }
        if (attempt < retries) {
          await new Promise((r) => setTimeout(r, 800 * (attempt + 1)));
        }
      }
    }
  }

  throw lastError || new Error(`Failed to request ${endpoint}`);
}

/** Non-idempotent turn submission: never retries on 4xx, 5xx, or timeouts. */
async function postNonIdempotentTurn<T>(endpoint: string, options: RequestInit): Promise<T> {
  const bases = getApiBases();
  let lastError: any = null;

  for (let i = 0; i < bases.length; i++) {
    const url = `${bases[i]}${endpoint}`;
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timeoutId = controller ? setTimeout(() => controller.abort(), TURN_REQUEST_TIMEOUT_MS) : null;

    try {
      const res = await fetch(url, {
        ...options,
        signal: controller?.signal,
        headers: {
          'Content-Type': 'application/json',
          ...(options.headers || {})
        }
      });

      if (res.status === 423) {
        throw new HttpStatusError('A turn is already processing. Please wait.', 423);
      }

      if (!res.ok) {
        const errBody = await res.json().catch(() => ({}));
        throw new HttpStatusError(errBody.message || `API error: ${res.status} ${res.statusText}`, res.status);
      }

      return await res.json();
    } catch (err: any) {
      lastError = err;
      // Do not retry non-idempotent POST /chat/turn on HTTP responses or timeouts/aborts.
      if (err instanceof HttpStatusError || err?.name === 'AbortError') {
        throw err;
      }
      // Only fall back to secondary API base if the primary relative proxy failed pre-response (e.g. TypeError).
      if (i === bases.length - 1) {
        throw err;
      }
    } finally {
      if (timeoutId) clearTimeout(timeoutId);
    }
  }

  throw lastError || new Error(`Failed to request ${endpoint}`);
}

export interface InitSessionResponse {
  sessionToken: string;
  sessionId: string;
  status: string;
  outletId: string;
  welcomeMessage: string;
  executionMode?: 'AGENTFORCE' | 'SIMPLE_MENU';
  isAuthenticated?: boolean;
  customerName?: string | null;
  customerEmail?: string | null;
  cartToken?: string | null;
  executiveConnected?: boolean;
  executiveConversationId?: string | null;
  recentCaseNumber?: string | null;
  history?: Array<{
    id: string;
    turnNumber: number;
    userQuery: string;
    agentText: string;
    createdAt?: string | Date;
  }>;
  displayBlocks: ChatDisplayBlock[];
}

export interface TurnResponse {
  turnId: string;
  turnNumber: number;
  agentText: string;
  executionMode?: 'AGENTFORCE' | 'SIMPLE_MENU';
  agentProof?: {
    source: string;
    agentId: string | null;
  } | null;
  displayBlocks: ChatDisplayBlock[];
  executiveConnected?: boolean;
  executiveConversationId?: string | null;
}

export interface ExecutiveConnectResponse {
  connected: boolean;
  conversationId: string | null;
  channel: string;
  queue: string;
  message: string;
}

export interface ExecutiveEntry {
  id: string;
  senderRole: 'CUSTOMER' | 'EXECUTIVE' | 'SYSTEM';
  senderName: string;
  text: string;
  timestamp: number;
}

export const chatApi = {
  async initSession(outletId?: string): Promise<InitSessionResponse> {
    const existingToken = getStoredChatSessionToken();
    const jwt = typeof window !== 'undefined' ? localStorage.getItem('mylapore_token') : null;
    const guestCartToken = typeof window !== 'undefined' ? getOrCreateGuestSessionToken() : null;
    const headers: Record<string, string> = {};
    if (jwt) headers.Authorization = `Bearer ${jwt}`;
    if (guestCartToken) headers['x-session-token'] = guestCartToken;

    const data = await requestWithRetry<InitSessionResponse>('/chat/session', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        sessionToken: existingToken || undefined,
        outletId: outletId || 'outlet-mylapore-001',
        cartToken: guestCartToken || undefined
      })
    });

    if (data.sessionToken) {
      storeChatSessionToken(data.sessionToken);
    }
    if (typeof window !== 'undefined' && data.cartToken && !localStorage.getItem('mylapore_session_token')) {
      localStorage.setItem('mylapore_session_token', data.cartToken);
    }
    return data;
  },

  async sendTurn(message: string, sessionToken: string): Promise<TurnResponse> {
    return postNonIdempotentTurn<TurnResponse>('/chat/turn', {
      method: 'POST',
      headers: {
        'x-chat-session-token': sessionToken
      },
      body: JSON.stringify({ message })
    });
  },

  async sendTurnStream(
    message: string,
    sessionToken: string,
    handlers?: {
      onStatus?: (stage: string) => void;
      onChunk?: (delta: string) => void;
    }
  ): Promise<TurnResponse> {
    const bases =
      typeof window === 'undefined'
        ? [FALLBACK_API]
        : [FALLBACK_API, '/api/v1'];

    for (let i = 0; i < bases.length; i++) {
      const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
      const timeoutId = controller ? setTimeout(() => controller.abort(), TURN_REQUEST_TIMEOUT_MS) : null;

      try {
        const res = await fetch(`${bases[i]}/chat/turn/stream`, {
          method: 'POST',
          signal: controller?.signal,
          headers: {
            'Content-Type': 'application/json',
            Accept: 'text/event-stream',
            'x-chat-session-token': sessionToken
          },
          body: JSON.stringify({ message })
        });

        if (res.status === 423) {
          throw new HttpStatusError('A turn is already processing. Please wait.', 423);
        }

        if (!res.ok) {
          const errBody = await res.json().catch(() => ({}));
          throw new HttpStatusError(errBody.message || `API error: ${res.status} ${res.statusText}`, res.status);
        }

        const contentType = res.headers.get('content-type') || '';
        if (!contentType.includes('text/event-stream') || !res.body) {
          return (await res.json()) as TurnResponse;
        }

        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        let currentEvent = '';
        let completedResult: TurnResponse | null = null;
        let streamError: HttpStatusError | null = null;

        const handleLine = (rawLine: string) => {
          const line = rawLine.replace(/\r$/, '');
          if (!line) {
            currentEvent = '';
            return;
          }
          if (line.startsWith('event:')) {
            currentEvent = line.slice(6).trim();
            return;
          }
          if (!line.startsWith('data:')) return;
          const payloadStr = line.slice(5).trim();
          if (!payloadStr) return;

          try {
            const parsed = JSON.parse(payloadStr);
            if (currentEvent === 'status') {
              handlers?.onStatus?.(parsed?.stage || 'thinking');
            } else if (currentEvent === 'chunk') {
              if (typeof parsed?.delta === 'string' && parsed.delta) {
                handlers?.onChunk?.(parsed.delta);
              }
            } else if (currentEvent === 'complete') {
              completedResult = parsed as TurnResponse;
            } else if (currentEvent === 'error') {
              streamError = new HttpStatusError(
                parsed?.message || 'Chat turn failed',
                Number(parsed?.statusCode || 500)
              );
            }
          } catch {
            /* ignore malformed SSE line */
          }
        };

        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split('\n');
          buffer = lines.pop() ?? '';
          for (const line of lines) {
            handleLine(line);
          }
        }
        if (buffer.trim()) {
          handleLine(buffer);
        }

        if (streamError) throw streamError;
        if (completedResult) return completedResult;
        throw new Error('Chat stream ended before completion');
      } catch (err: any) {
        if (err instanceof HttpStatusError && err.status >= 400 && err.status < 500) {
          throw err;
        }
        if (err?.name === 'AbortError') {
          throw err;
        }
        if (i === bases.length - 1) {
          // Graceful fallback to non-streaming /chat/turn if SSE stream was interrupted or unsupported
          return postNonIdempotentTurn<TurnResponse>('/chat/turn', {
            method: 'POST',
            headers: {
              'x-chat-session-token': sessionToken
            },
            body: JSON.stringify({ message })
          });
        }
      } finally {
        if (timeoutId) clearTimeout(timeoutId);
      }
    }

    return this.sendTurn(message, sessionToken);
  },

  async getDisplayBlocks(turnId: string, sessionToken: string): Promise<ChatDisplayBlock[]> {
    return requestWithRetry<ChatDisplayBlock[]>(`/chat/display/${turnId}`, {
      method: 'GET',
      headers: { 'x-chat-session-token': sessionToken }
    });
  },

  async getSimpleMenuCategories(): Promise<CategoryButton[]> {
    return requestWithRetry<CategoryButton[]>('/chat/simple-menu/categories', {
      method: 'GET'
    });
  },

  async getSimpleMenuItems(categorySlug?: string, query?: string): Promise<MenuItemCardData[]> {
    const params = new URLSearchParams();
    if (categorySlug) params.append('categorySlug', categorySlug);
    if (query) params.append('query', query);
    return requestWithRetry<MenuItemCardData[]>(`/chat/simple-menu/items?${params.toString()}`, {
      method: 'GET'
    });
  },

  async connectExecutive(
    sessionToken: string,
    payload?: { reason?: string; caseNumber?: string }
  ): Promise<ExecutiveConnectResponse> {
    return requestWithRetry<ExecutiveConnectResponse>('/chat/executive/connect', {
      method: 'POST',
      headers: { 'x-chat-session-token': sessionToken },
      body: JSON.stringify(payload || {})
    });
  },

  async sendExecutiveMessage(message: string, sessionToken: string): Promise<{ sent: boolean; entryId?: string }> {
    return postNonIdempotentTurn<{ sent: boolean; entryId?: string }>('/chat/executive/message', {
      method: 'POST',
      headers: { 'x-chat-session-token': sessionToken },
      body: JSON.stringify({ message })
    });
  },

  async getExecutiveMessages(
    sessionToken: string,
    after = 0
  ): Promise<{ connected: boolean; conversationId: string | null; entries: ExecutiveEntry[] }> {
    return requestWithRetry<{ connected: boolean; conversationId: string | null; entries: ExecutiveEntry[] }>(
      `/chat/executive/messages?after=${encodeURIComponent(String(after))}`,
      {
        method: 'GET',
        headers: { 'x-chat-session-token': sessionToken }
      },
      0
    );
  },

  async disconnectExecutive(sessionToken: string): Promise<{ closed: boolean }> {
    return requestWithRetry<{ closed: boolean }>(
      '/chat/executive/disconnect',
      {
        method: 'POST',
        headers: { 'x-chat-session-token': sessionToken },
        body: JSON.stringify({})
      },
      0
    );
  }
};
