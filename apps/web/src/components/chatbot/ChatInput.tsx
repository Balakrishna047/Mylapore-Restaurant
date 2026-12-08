'use client';

import React, { useState, useRef, useEffect } from 'react';
import { Send, Mic } from 'lucide-react';

interface QuickPrompt {
  label: string;
  text: string;
}

interface ChatInputProps {
  onSendMessage: (message: string) => void;
  isLoading: boolean;
  quickPrompts?: QuickPrompt[];
  placeholder?: string;
  onOpenVoice?: () => void;
}

const DEFAULT_PROMPTS: QuickPrompt[] = [
  { label: '✨ Make it spicier', text: 'Show spicy South Indian dishes' },
  { label: '🌱 Vegan only', text: 'Show vegan options' },
  { label: '🪙 Under $12', text: 'Show dishes under $12' },
  { label: '🎲 Surprise me', text: 'Recommend chef favorites' }
];

export const ChatInput: React.FC<ChatInputProps> = ({
  onSendMessage,
  isLoading,
  quickPrompts = DEFAULT_PROMPTS,
  placeholder = 'Tell me your craving...',
  onOpenVoice
}) => {
  const [inputText, setInputText] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!isLoading) {
      inputRef.current?.focus();
    }
  }, [isLoading]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = inputText.trim();
    if (!trimmed || isLoading) return;
    onSendMessage(trimmed);
    setInputText('');
  };

  return (
    <div className="border-t border-purple-100 bg-white/95 backdrop-blur-md">
      {/* Quick Prompts Bar */}
      {quickPrompts && quickPrompts.length > 0 && (
        <div className="px-3 py-2 border-b border-purple-50 bg-[#FAF6FE] overflow-x-auto scrollbar-none flex gap-1.5 flex-nowrap">
          {quickPrompts.map((p, idx) => (
            <button
              key={idx}
              type="button"
              onClick={() => onSendMessage(p.text)}
              disabled={isLoading}
              className="flex-shrink-0 text-[11px] font-semibold px-3 py-1 rounded-full bg-white hover:bg-purple-50 text-[#2E2640] border border-purple-100 transition-colors active:scale-95 disabled:opacity-50 shadow-2xs cursor-pointer"
            >
              {p.label}
            </button>
          ))}
        </div>
      )}

      {/* Input Field, Submit & Voice Button (Designs 01 & 02) */}
      <form onSubmit={handleSubmit} className="p-3 flex items-center gap-2 bg-white">
        <div className="flex-1 flex items-center gap-1.5 px-3.5 py-1.5 rounded-full bg-[#FAF6FE] border border-purple-100 focus-within:ring-2 focus-within:ring-purple-300/60 transition-all">
          <input
            ref={inputRef}
            type="text"
            value={inputText}
            onChange={(e) => setInputText(e.target.value)}
            placeholder={placeholder}
            disabled={isLoading}
            maxLength={500}
            aria-label="Ask about menu items, diet filters or dish details"
            className="flex-1 py-1.5 bg-transparent text-xs sm:text-sm text-[#171321] placeholder:text-[#8E849F] focus:outline-none disabled:opacity-50"
          />
          <button
            type="submit"
            disabled={!inputText.trim() || isLoading}
            aria-label="Send message"
            className="p-1.5 rounded-full bg-[#171321] hover:bg-[#2C2440] text-white transition-all active:scale-95 disabled:opacity-35 disabled:cursor-not-allowed flex items-center justify-center cursor-pointer"
          >
            <Send className="w-3.5 h-3.5" />
          </button>
        </div>
        {onOpenVoice && (
          <button
            type="button"
            onClick={onOpenVoice}
            title="Voice Ordering"
            aria-label="Open voice ordering"
            className="w-10 h-10 rounded-full mylapore-mic-btn text-white flex items-center justify-center shrink-0 cursor-pointer hover:scale-105 active:scale-95 transition-transform"
          >
            <Mic className="w-4 h-4" />
          </button>
        )}
      </form>
    </div>
  );
};

export default ChatInput;
