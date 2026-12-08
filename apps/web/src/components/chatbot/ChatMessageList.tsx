'use client';

import React, { useRef, useEffect } from 'react';
import Link from 'next/link';
import { User, AlertCircle, RefreshCw, CheckCircle2, Headphones } from 'lucide-react';
import {
  ChatMessage,
  MenuItemCardData,
  MenuItemDetailData
} from './chat.types';
import { CategoryButtons } from './CategoryButtons';
import { MenuItemList } from './MenuItemList';
import { WelcomeScreen } from './WelcomeScreen';

interface ChatMessageListProps {
  messages: ChatMessage[];
  isLoading: boolean;
  error: string | null;
  onSelectCategory: (categorySlug: string, categoryName: string) => void;
  onViewItemDetail: (item: MenuItemCardData) => void;
  onSelectDetailBlock: (detail: MenuItemDetailData) => void;
  onSelectPrompt: (promptText: string) => void;
  onResetChat: () => void;
  isExecutiveMode?: boolean;
  isConnectingExecutive?: boolean;
  onConnectExecutive?: (reason?: string, caseNumber?: string) => void;
}

function renderInlineMarkdown(text: string, isAgent: boolean): React.ReactNode[] {
  const tokenRegex = /(\*\*[^*]+\*\*|`[^`]+`|\[[^\]]+\]\(\/[^\s)]+\)|(?:^|(?<=[\s(:]))\/(?:checkout|orders|support|menu|auth\/(?:login|register)|products\/[a-z0-9-]+|category\/[a-z0-9-]+)\b)/gi;
  const parts = text.split(tokenRegex);
  const linkClass = isAgent
    ? 'underline font-semibold text-primary hover:text-primary-dark'
    : 'underline font-semibold text-white hover:text-amber-100';

  return parts.map((part, idx) => {
    if (!part) return null;
    if (part.startsWith('**') && part.endsWith('**') && part.length > 4) {
      return (
        <strong key={idx} className="font-semibold">
          {part.slice(2, -2)}
        </strong>
      );
    }
    if (part.startsWith('`') && part.endsWith('`') && part.length > 2) {
      const inner = part.slice(1, -1);
      if (/^\/(?:checkout|orders|support|menu|auth\/(?:login|register)|products\/[a-z0-9-]+|category\/[a-z0-9-]+)$/i.test(inner)) {
        return (
          <Link key={idx} href={inner} className={linkClass}>
            {inner}
          </Link>
        );
      }
      return (
        <code
          key={idx}
          className={`px-1 py-0.5 rounded font-mono text-[11px] ${
            isAgent ? 'bg-amber-50 text-amber-900 border border-amber-200/70' : 'bg-white/20 text-white'
          }`}
        >
          {inner}
        </code>
      );
    }
    const mdLinkMatch = part.match(/^\[([^\]]+)\]\((\/[^\s)]+)\)$/);
    if (mdLinkMatch) {
      return (
        <Link key={idx} href={mdLinkMatch[2]} className={linkClass}>
          {mdLinkMatch[1]}
        </Link>
      );
    }
    if (/^\/(?:checkout|orders|support|menu|auth\/(?:login|register)|products\/[a-z0-9-]+|category\/[a-z0-9-]+)$/i.test(part)) {
      return (
        <Link key={idx} href={part} className={linkClass}>
          {part}
        </Link>
      );
    }
    return <React.Fragment key={idx}>{part}</React.Fragment>;
  });
}

function FormattedMessageText({ text, isAgent }: { text: string; isAgent: boolean }) {
  const lines = (text || '').split(/\r?\n/);
  const elements: React.ReactNode[] = [];
  let listType: 'ul' | 'ol' | null = null;
  let listItems: string[] = [];

  const flushList = (keyPrefix: number) => {
    if (!listType || listItems.length === 0) return;
    if (listType === 'ul') {
      elements.push(
        <ul key={`ul-${keyPrefix}`} className="list-disc pl-4 space-y-1 my-1">
          {listItems.map((item, idx) => (
            <li key={idx}>{renderInlineMarkdown(item, isAgent)}</li>
          ))}
        </ul>
      );
    } else {
      elements.push(
        <ol key={`ol-${keyPrefix}`} className="list-decimal pl-4 space-y-1 my-1">
          {listItems.map((item, idx) => (
            <li key={idx}>{renderInlineMarkdown(item, isAgent)}</li>
          ))}
        </ol>
      );
    }
    listType = null;
    listItems = [];
  };

  lines.forEach((line, idx) => {
    const bulletMatch = line.match(/^\s*(?:[-*•])\s+(.*)$/);
    const numMatch = line.match(/^\s*\d+\.\s+(.*)$/);

    if (bulletMatch) {
      if (listType !== 'ul') flushList(idx);
      listType = 'ul';
      listItems.push(bulletMatch[1]);
      return;
    }

    if (numMatch) {
      if (listType !== 'ol') flushList(idx);
      listType = 'ol';
      listItems.push(numMatch[1]);
      return;
    }

    flushList(idx);
    if (line.trim() === '') {
      elements.push(<div key={`sp-${idx}`} className="h-1.5" />);
    } else {
      elements.push(
        <p key={`p-${idx}`} className="leading-relaxed">
          {renderInlineMarkdown(line, isAgent)}
        </p>
      );
    }
  });

  flushList(lines.length);
  return <div className="space-y-0.5 break-words">{elements}</div>;
}

export const ChatMessageList: React.FC<ChatMessageListProps> = ({
  messages,
  isLoading,
  error,
  onSelectCategory,
  onViewItemDetail,
  onSelectDetailBlock,
  onSelectPrompt,
  onResetChat,
  isExecutiveMode = false,
  isConnectingExecutive = false,
  onConnectExecutive
}) => {
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const [openProofIds, setOpenProofIds] = React.useState<Set<string>>(new Set());

  const toggleProof = (id: string) => {
    setOpenProofIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const hasActiveStream = messages.some((m) => m.isStreaming);
  const streamingLength = messages.find((m) => m.isStreaming)?.text.length ?? 0;

  useEffect(() => {
    // Immediate scroll on mount/render and live stream updates
    messagesEndRef.current?.scrollIntoView({ behavior: 'auto' });
    if (hasActiveStream) return;
    // Delayed smooth scroll to account for dialog enter animations and image hydration
    const timer = setTimeout(() => {
      messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
    }, 250);
    return () => clearTimeout(timer);
  }, [messages.length, isLoading, hasActiveStream, streamingLength]);

  return (
    <div className="flex-1 overflow-y-auto p-4 space-y-4 bg-[#FAF7F2]">
      {/* Show Welcome Screen if empty or first turn */}
      {messages.length === 0 && (
        <WelcomeScreen onSelectPrompt={onSelectPrompt} disabled={isLoading} />
      )}

      {/* Message History */}
      {messages.map((msg) => {
        if (msg.sender === 'system') {
          return (
            <div key={msg.id} className="flex justify-center my-1">
              <div className="px-3 py-1.5 rounded-full bg-emerald-50 border border-emerald-200 text-emerald-900 text-[11px] font-medium text-center max-w-[92%]">
                <FormattedMessageText text={msg.text} isAgent={true} />
              </div>
            </div>
          );
        }

        const isExecutive = msg.sender === 'executive';
        const isInbound = msg.sender === 'agent' || isExecutive;
        const caseMatch = msg.sender === 'agent' ? msg.text.match(/\b(0\d{7})\b/) : null;
        return (
          <div
            key={msg.id}
            className={`flex flex-col ${isInbound ? 'items-start' : 'items-end'}`}
          >
            <div className="flex items-start gap-2 max-w-[90%]">
              {isInbound && (
                <div
                  className={`w-8 h-8 rounded-full text-white flex items-center justify-center text-xs font-bold shadow-xs flex-shrink-0 mt-0.5 ${
                    isExecutive
                      ? 'bg-gradient-to-tr from-emerald-700 to-teal-600'
                      : 'bg-gradient-to-tr from-amber-700 to-primary'
                  }`}
                >
                  {isExecutive ? <Headphones className="w-4 h-4 text-white" /> : '🛕'}
                </div>
              )}
              <div
                className={`p-3 rounded-2xl text-xs sm:text-sm leading-relaxed ${
                  isExecutive
                    ? 'bg-emerald-50 text-stone-900 border border-emerald-300 shadow-xs rounded-tl-sm'
                    : isInbound
                    ? 'bg-white text-stone-900 border border-amber-200/80 shadow-xs rounded-tl-sm'
                    : 'bg-primary text-white shadow-xs rounded-tr-sm'
                }`}
              >
                {isExecutive && (
                  <p className="text-[10px] font-bold uppercase tracking-wider text-emerald-800 mb-1">
                    {msg.senderName || 'Mylapore Customer Executive'}
                  </p>
                )}
                <FormattedMessageText text={msg.text} isAgent={isInbound} />
                {msg.isStreaming && (
                  <span className="inline-block w-1.5 h-3.5 bg-primary/80 animate-pulse align-middle ml-1 rounded-xs" />
                )}

                {caseMatch && !isExecutiveMode && onConnectExecutive && (
                  <div className="mt-2.5 pt-2 border-t border-amber-200/70">
                    <button
                      type="button"
                      disabled={isConnectingExecutive}
                      onClick={() => onConnectExecutive(`Live support follow-up for Case ${caseMatch[1]}`, caseMatch[1])}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-700 hover:bg-emerald-800 disabled:opacity-60 text-white text-[11px] font-bold shadow-xs transition-colors cursor-pointer"
                    >
                      <Headphones className="w-3.5 h-3.5" />
                      <span>
                        {isConnectingExecutive ? 'Connecting...' : 'Connect with Customer Executive'}
                      </span>
                    </button>
                  </div>
                )}

                {/* Render verified Display Blocks */}
                {msg.displayBlocks && msg.displayBlocks.length > 0 && (
                  <div className="mt-3 space-y-3">
                    {msg.displayBlocks.map((block, idx) => {
                      if (block.type === 'category_buttons' && block.payload?.categories) {
                        return (
                          <CategoryButtons
                            key={idx}
                            categories={block.payload.categories}
                            onSelect={onSelectCategory}
                            disabled={isLoading}
                          />
                        );
                      }
                      if (block.type === 'menu_item_list' && block.payload?.items) {
                        return (
                          <MenuItemList
                            key={idx}
                            items={block.payload.items}
                            onViewDetails={onViewItemDetail}
                          />
                        );
                      }
                      if (block.type === 'menu_item_detail' && block.payload) {
                        return (
                          <button
                            key={idx}
                            onClick={() => onSelectDetailBlock(block.payload)}
                            className="w-full text-left p-3 rounded-xl bg-amber-50 border border-amber-300 hover:bg-amber-100 transition-colors block shadow-2xs"
                          >
                            <div className="flex items-center justify-between">
                              <span className="font-serif font-bold text-xs text-stone-900">
                                {block.payload.name}
                              </span>
                              <span className="font-bold text-xs text-primary">
                                {block.payload.priceFormatted}
                              </span>
                            </div>
                            <p className="text-[11px] text-stone-600 line-clamp-1 mt-0.5">
                              {block.payload.description}
                            </p>
                            <span className="text-[10px] text-primary font-semibold underline mt-1 block">
                              Click to view full recipe & allergen matrix →
                            </span>
                          </button>
                        );
                      }
                      return null;
                    })}
                  </div>
                )}
              </div>
              {!isInbound && (
                <div className="w-8 h-8 rounded-full bg-gradient-to-tr from-primary to-amber-700 text-white flex items-center justify-center text-xs font-bold shadow-xs flex-shrink-0 mt-0.5">
                  <User className="w-4 h-4 text-white" />
                </div>
              )}
            </div>

            {/* Verification Metadata Pill & Proof Drawer for Testing */}
            <div className="flex flex-col gap-1 mt-1.5 px-10 w-full">
              <div className="flex flex-wrap items-center gap-1.5">
                {isExecutive && (
                  <span className="inline-flex items-center gap-1 text-[10px] font-bold text-emerald-800 bg-emerald-50 border border-emerald-300/80 px-2 py-0.5 rounded-full shadow-2xs">
                    <Headphones className="w-3 h-3 text-emerald-600" />
                    Salesforce Enhanced Chat • Live Executive
                  </span>
                )}
                {msg.sender === 'agent' && !msg.isStreaming && msg.executionMode === 'AGENTFORCE' && (
                  <span className="inline-flex items-center gap-1 text-[10px] font-bold text-emerald-800 bg-emerald-50 border border-emerald-300/80 px-2 py-0.5 rounded-full shadow-2xs">
                    <CheckCircle2 className="w-3 h-3 text-emerald-600" />
                    Answered by Salesforce AI Agent
                  </span>
                )}
                {msg.sender === 'agent' && !msg.isStreaming && msg.executionMode === 'SIMPLE_MENU' && (
                  <span className="inline-flex items-center gap-1 text-[10px] font-bold text-stone-700 bg-stone-100 border border-stone-300 px-2 py-0.5 rounded-full shadow-2xs">
                    Answered by menu assistant (no AI)
                  </span>
                )}
                {msg.sender === 'agent' && msg.executionMode === 'AGENTFORCE' && msg.agentProof && (
                  <button
                    type="button"
                    onClick={() => toggleProof(msg.id)}
                    className="inline-flex items-center gap-1 text-[10px] font-bold text-amber-900 bg-amber-100 hover:bg-amber-200 border border-amber-300/90 px-2.5 py-0.5 rounded-full shadow-2xs transition-all active:scale-95 cursor-pointer ml-1"
                  >
                    <span>⚡ {openProofIds.has(msg.id) ? 'Hide Live Proof' : 'View Agentforce Proof'}</span>
                  </button>
                )}
                <span className="text-[10px] text-stone-400 ml-auto">
                  {new Date(msg.timestamp).toLocaleTimeString([], {
                    hour: '2-digit',
                    minute: '2-digit'
                  })}
                </span>
              </div>

              {/* Expandable Agentforce Proof Card */}
              {msg.sender === 'agent' && msg.executionMode === 'AGENTFORCE' && msg.agentProof && openProofIds.has(msg.id) && (
                <div className="p-3.5 rounded-xl bg-amber-50/95 border border-amber-300 text-[11px] text-stone-800 space-y-1.5 font-mono shadow-md mt-1.5 max-w-[95%] animate-in fade-in duration-150">
                  <div className="flex items-center justify-between text-amber-900 font-bold border-b border-amber-200/80 pb-1.5">
                    <span className="flex items-center gap-1">⚡ AGENTFORCE RESPONSE DETAILS</span>
                  </div>
                  <div><span className="text-stone-500 font-sans">Provider:</span> {msg.agentProof.source}</div>
                  <div><span className="text-stone-500 font-sans">Agent ID:</span> <span className="text-primary font-bold">{msg.agentProof.agentId || 'not configured'}</span></div>
                  <div className="text-[10px] text-stone-600 italic font-sans pt-1 border-t border-amber-200/60">
                    &quot;The AI talks; the backend decides.&quot; — Master Spec v2.7
                  </div>
                </div>
              )}
            </div>
          </div>
        );
      })}

      {/* Loading indicator */}
      {isLoading && !hasActiveStream && (
        <div className="flex items-center gap-2 text-stone-600 text-xs px-2 py-1">
          <div className="w-8 h-8 rounded-full bg-amber-600/20 text-amber-700 flex items-center justify-center text-xs font-bold">
            🛕
          </div>
          <div className="flex items-center gap-1.5 p-2.5 rounded-xl bg-white border border-amber-200/80 shadow-xs">
            <span className="w-1.5 h-1.5 rounded-full bg-primary animate-bounce"></span>
            <span className="w-1.5 h-1.5 rounded-full bg-primary animate-bounce [animation-delay:0.2s]"></span>
            <span className="w-1.5 h-1.5 rounded-full bg-primary animate-bounce [animation-delay:0.4s]"></span>
            <span className="text-[11px] text-stone-600 font-medium pl-1 flex items-center gap-1">
              <span>Preparing response...</span>
            </span>
          </div>
        </div>
      )}

      {/* Error Banner */}
      {error && (
        <div className="p-3 rounded-xl bg-red-50 border border-red-200 flex items-start gap-2 text-xs text-red-800">
          <AlertCircle className="w-4 h-4 text-red-500 flex-shrink-0 mt-0.5" />
          <div className="flex-1">
            <span>{error}</span>
            <button
              onClick={onResetChat}
              className="flex items-center gap-1 font-bold underline mt-1 text-red-700 hover:text-red-900"
            >
              <RefreshCw className="w-3 h-3" /> Reconnect Session
            </button>
          </div>
        </div>
      )}

      <div ref={messagesEndRef} />
    </div>
  );
};

export default ChatMessageList;
