'use client';

import React from 'react';
import { X, Minus, Plus, RotateCcw, Headphones } from 'lucide-react';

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
  return (
    <div
      className={`flex items-center justify-between px-4 py-3 text-white border-b rounded-t-2xl shadow-md ${
        isExecutiveMode
          ? 'bg-gradient-to-r from-emerald-800 via-emerald-700 to-teal-700 border-emerald-600/40'
          : 'bg-gradient-to-r from-amber-700 via-primary to-orange-700 border-amber-600/30'
      }`}
    >
      <div className="flex items-center gap-3 min-w-0">
        <div className="relative flex items-center justify-center w-10 h-10 rounded-full bg-white/20 border border-amber-200/40 text-amber-100 font-serif text-lg font-bold shadow-inner flex-shrink-0">
          {isExecutiveMode ? <Headphones className="w-5 h-5 text-white" /> : '🛕'}
          <span className="absolute bottom-0 right-0 w-3 h-3 bg-emerald-400 border-2 border-amber-700 rounded-full" />
        </div>
        <div className="flex flex-col min-w-0">
          <div className="flex items-center gap-1.5 flex-wrap">
            <h3 className="font-serif font-bold text-base tracking-wide text-white truncate">
              {isExecutiveMode ? 'Customer Executive' : 'Mylapore Concierge'}
            </h3>
            <span className="inline-flex items-center gap-1 text-[10px] font-bold bg-emerald-600 text-white px-2 py-0.5 rounded-full shadow-xs border border-emerald-400/50">
              <span className="w-1.5 h-1.5 rounded-full bg-emerald-200 animate-pulse" />
              {isExecutiveMode ? 'Enhanced Chat Live' : 'Salesforce Connected'}
            </span>
          </div>
          <p className="text-xs text-amber-100/90 font-medium flex items-center gap-1.5 truncate">
            {isExecutiveMode ? (
              <span>🎧 Mylapore Support Queue</span>
            ) : (
              <>
                <span>⚡ Einstein Agentforce AI</span>
                <span>•</span>
                <span>Grounded Catalog</span>
              </>
            )}
          </p>
        </div>
      </div>

      <div className="flex items-center gap-1 text-white/90 flex-shrink-0">
        {isExecutiveMode ? (
          onDisconnectExecutive && (
            <button
              type="button"
              onClick={onDisconnectExecutive}
              title="Switch back to AI Concierge"
              className="px-2 py-1 rounded-lg bg-white/20 hover:bg-white/30 text-[10px] font-bold text-white transition-colors cursor-pointer"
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
              className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-white/20 hover:bg-white/30 disabled:opacity-60 text-[10px] font-bold text-white transition-colors cursor-pointer"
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
          className="p-1.5 rounded-lg hover:bg-white/20 hover:text-white transition-colors"
        >
          <RotateCcw className="w-4 h-4" />
        </button>
        <button
          onClick={onMinimize}
          title={isMinimized ? 'Expand' : 'Minimize'}
          aria-label={isMinimized ? 'Expand' : 'Minimize'}
          className="p-1.5 rounded-lg hover:bg-white/20 hover:text-white transition-colors hidden sm:inline-flex"
        >
          {isMinimized ? <Plus className="w-4 h-4" /> : <Minus className="w-4 h-4" />}
        </button>
        <button
          onClick={onClose}
          title="Close Concierge"
          aria-label="Close Concierge"
          className="p-1.5 rounded-lg hover:bg-white/20 hover:text-white transition-colors"
        >
          <X className="w-4 h-4" />
        </button>
      </div>
    </div>
  );
};

export default ChatHeader;
