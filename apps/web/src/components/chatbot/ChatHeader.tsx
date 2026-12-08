'use client';

import React from 'react';
import { X, Minus, Plus, RotateCcw, Headphones, ShoppingBag } from 'lucide-react';
import { useCart } from '@/context/CartContext';

interface ChatHeaderProps {
  onClose: () => void;
  onMinimize: () => void;
  onReset: () => void;
  isMinimized: boolean;
  isExecutiveMode?: boolean;
  isConnectingExecutive?: boolean;
  onConnectExecutive?: () => void;
  onDisconnectExecutive?: () => void;
}

export const ChatHeader: React.FC<ChatHeaderProps> = ({
  onClose,
  onMinimize,
  onReset,
  isMinimized,
  isExecutiveMode = false,
  isConnectingExecutive = false,
  onConnectExecutive,
  onDisconnectExecutive
}) => {
  const { itemCount, openCart } = useCart();

  return (
    <div
      className={`flex items-center justify-between gap-1.5 px-3 py-2.5 border-b rounded-t-2xl shadow-sm ${
        isExecutiveMode
          ? 'bg-gradient-to-r from-emerald-800 via-emerald-700 to-teal-700 text-white border-emerald-600/40'
          : 'bg-[#171321] text-white border-white/10'
      }`}
    >
      <div className="flex items-center gap-2 min-w-0 flex-1">
        {isExecutiveMode ? (
          <div className="relative flex items-center justify-center w-9 h-9 rounded-full bg-white/20 border border-emerald-200/40 text-white font-bold shadow-inner flex-shrink-0">
            <Headphones className="w-4 h-4 text-white" />
            <span className="absolute bottom-0 right-0 w-2.5 h-2.5 bg-emerald-400 border-2 border-emerald-800 rounded-full" />
          </div>
        ) : (
          <div className="relative w-9 h-9 rounded-full mylapore-orb-sm flex-shrink-0">
            <span className="absolute bottom-0 right-0 w-2.5 h-2.5 bg-emerald-400 border-2 border-[#171321] rounded-full" />
          </div>
        )}
        <div className="flex flex-col min-w-0">
          <div className="flex items-center gap-1.5">
            <h3 className="font-bold text-sm leading-tight tracking-tight text-white whitespace-nowrap">
              {isExecutiveMode ? 'Customer Executive' : 'Mylapore Agent'}
            </h3>
            <span className="inline-flex items-center gap-1 text-[9.5px] font-bold bg-emerald-500/20 text-emerald-300 px-1.5 py-0.5 rounded-full border border-emerald-400/30 whitespace-nowrap">
              <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
              {isExecutiveMode ? 'Enhanced Chat' : 'Online'}
            </span>
          </div>
          <p className="text-[10.5px] text-purple-200/90 font-medium flex items-center gap-1 whitespace-nowrap">
            {isExecutiveMode ? (
              <span>🎧 Mylapore Support Queue</span>
            ) : (
              <span>⚡ Einstein Agentforce AI</span>
            )}
          </p>
        </div>
      </div>

      <div className="flex items-center gap-0.5 text-white/90 flex-shrink-0">
        {itemCount > 0 && (
          <button
            type="button"
            onClick={openCart}
            title="View Cart"
            aria-label={`View Cart (${itemCount} items)`}
            className="relative inline-flex items-center gap-1 px-1.5 py-1 rounded-lg bg-white/20 hover:bg-white/30 text-[10px] font-bold text-white transition-colors cursor-pointer mr-0.5"
          >
            <ShoppingBag className="w-3 h-3" />
            <span>{itemCount}</span>
          </button>
        )}
        {isExecutiveMode ? (
          onDisconnectExecutive && (
            <button
              type="button"
              onClick={onDisconnectExecutive}
              title="Switch back to AI Concierge"
              className="px-2 py-1 rounded-lg bg-white/20 hover:bg-white/30 text-[10px] font-bold text-white transition-colors cursor-pointer whitespace-nowrap"
            >
              Back to AI
            </button>
          )
        ) : (
          onConnectExecutive && (
            <button
              type="button"
              onClick={onConnectExecutive}
              disabled={isConnectingExecutive}
              title="Connect to a Live Customer Executive"
              aria-label="Connect to Live Customer Executive"
              className="inline-flex items-center gap-1 px-1.5 py-1 rounded-lg bg-white/20 hover:bg-white/30 disabled:opacity-60 text-[10px] font-bold text-white transition-colors cursor-pointer whitespace-nowrap"
            >
              <Headphones className="w-3 h-3" />
              <span className="hidden sm:inline">
                {isConnectingExecutive ? 'Connecting...' : 'Live Executive'}
              </span>
            </button>
          )
        )}
        <button
          onClick={onReset}
          title="Restart Conversation"
          aria-label="Restart Conversation"
          className="p-1 rounded-lg hover:bg-white/20 hover:text-white transition-colors"
        >
          <RotateCcw className="w-3.5 h-3.5" />
        </button>
        <button
          onClick={onMinimize}
          title={isMinimized ? 'Expand' : 'Minimize'}
          aria-label={isMinimized ? 'Expand' : 'Minimize'}
          className="p-1 rounded-lg hover:bg-white/20 hover:text-white transition-colors hidden sm:inline-flex"
        >
          {isMinimized ? <Plus className="w-3.5 h-3.5" /> : <Minus className="w-3.5 h-3.5" />}
        </button>
        <button
          onClick={onClose}
          title="Close Concierge"
          aria-label="Close Concierge"
          className="p-1 rounded-lg hover:bg-white/20 hover:text-white transition-colors"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>
    </div>
  );
};

export default ChatHeader;
