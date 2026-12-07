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
      className={`flex items-center justify-between gap-2 px-3 py-2.5 text-white border-b rounded-t-2xl shadow-md ${
        isExecutiveMode
          ? 'bg-gradient-to-r from-emerald-800 via-emerald-700 to-teal-700 border-emerald-600/40'
          : 'bg-gradient-to-r from-amber-700 via-primary to-orange-700 border-amber-600/30'
      }`}
    >
      <div className="flex items-center gap-2.5 min-w-0 flex-1">
        <div className="relative flex items-center justify-center w-9 h-9 rounded-full bg-white/20 border border-amber-200/40 text-amber-100 font-serif text-base font-bold shadow-inner flex-shrink-0">
          {isExecutiveMode ? <Headphones className="w-4 h-4 text-white" /> : '🛕'}
          <span className="absolute bottom-0 right-0 w-2.5 h-2.5 bg-emerald-400 border-2 border-amber-700 rounded-full" />
        </div>
        <div className="flex flex-col min-w-0">
          <div className="flex items-center gap-1.5 flex-wrap">
            <h3 className="font-serif font-bold text-[15px] leading-tight tracking-wide text-white whitespace-nowrap">
              {isExecutiveMode ? 'Customer Executive' : 'Mylapore Concierge'}
            </h3>
            <span className="inline-flex items-center gap-1 text-[9.5px] font-bold bg-emerald-600 text-white px-1.5 py-0.5 rounded-full shadow-xs border border-emerald-400/50 whitespace-nowrap">
              <span className="w-1.5 h-1.5 rounded-full bg-emerald-200 animate-pulse" />
              {isExecutiveMode ? 'Enhanced Chat Live' : 'Salesforce Connected'}
            </span>
          </div>
          <p className="text-[11px] text-amber-100/90 font-medium flex items-center gap-1.5 truncate">
            {isExecutiveMode ? (
              <span>🎧 Mylapore Support Queue</span>
            ) : (
              <>
                <span>⚡ Einstein Agentforce AI</span>
              </>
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
            className="relative inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-white/20 hover:bg-white/30 text-[10px] font-bold text-white transition-colors cursor-pointer mr-0.5"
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
              className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-white/20 hover:bg-white/30 disabled:opacity-60 text-[10px] font-bold text-white transition-colors cursor-pointer whitespace-nowrap"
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
