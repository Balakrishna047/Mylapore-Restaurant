'use client';

import React from 'react';
import { Sparkles } from 'lucide-react';
import { useCart } from '@/context/CartContext';

interface ChatLauncherProps {
  onClick: () => void;
  isOpen: boolean;
  onPrewarm?: () => void;
}

export const ChatLauncher: React.FC<ChatLauncherProps> = ({ onClick, isOpen, onPrewarm }) => {
  const { itemCount } = useCart();
  const hasCartItems = Boolean(itemCount && itemCount > 0);

  return (
    <button
      onClick={onClick}
      onMouseEnter={onPrewarm}
      onFocus={onPrewarm}
      onTouchStart={onPrewarm}
      aria-label="Open Mylapore Express Culinary Concierge"
      className={`fixed ${
        hasCartItems ? 'bottom-20 sm:bottom-6' : 'bottom-6'
      } right-6 z-50 group flex items-center gap-2.5 pl-2.5 pr-4 py-2 bg-[#171321] hover:bg-[#272038] text-white rounded-full shadow-2xl transition-all duration-200 active:scale-95 border border-white/15 backdrop-blur-md cursor-pointer ${
        isOpen
          ? 'opacity-0 scale-75 pointer-events-none translate-y-2'
          : 'opacity-100 scale-100 pointer-events-auto translate-y-0'
      }`}
    >
      <div className="relative w-9 h-9 rounded-full mylapore-orb-sm flex-shrink-0">
        <span className="absolute -top-0.5 -right-0.5 flex h-2.5 w-2.5">
          <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75"></span>
          <span className="relative inline-flex rounded-full h-2.5 w-2.5 bg-emerald-400 border border-[#171321]"></span>
        </span>
      </div>
      <div className="flex flex-col text-left">
        <span className="text-[10px] font-semibold uppercase tracking-wider text-amber-200/90">
          Agent Concierge
        </span>
        <span className="text-xs font-bold leading-tight flex items-center gap-1">
          Ask Concierge <Sparkles className="w-3 h-3 text-amber-300" />
        </span>
      </div>
    </button>
  );
};
