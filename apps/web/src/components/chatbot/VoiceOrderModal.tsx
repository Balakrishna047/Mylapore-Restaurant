'use client';

import React, { useState, useEffect, useRef, useCallback } from 'react';
import { X, Mic, MicOff, MessageCircle, Sparkles, ShoppingBag, ArrowRight, Volume2 } from 'lucide-react';
import { useCart } from '@/context/CartContext';

interface VoiceOrderModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSubmitQuery: (query: string) => Promise<void> | void;
  onOpenTextChat?: () => void;
}

const SAMPLE_VOICE_CRAVINGS = [
  'Something spicy and vegan under $15',
  'Classic crispy dosa & idly batter for breakfast',
  'Mild comfort kootu or sambar with rice',
  'Traditional South Indian sweet dessert'
];

export const VoiceOrderModal: React.FC<VoiceOrderModalProps> = ({
  isOpen,
  onClose,
  onSubmitQuery,
  onOpenTextChat
}) => {
  const { itemCount, openCart } = useCart();
  const [isListening, setIsListening] = useState(false);
  const [transcript, setTranscript] = useState('');
  const [statusNote, setStatusNote] = useState('Tap the mic and tell me what you are craving');
  const [speechSupported, setSpeechSupported] = useState(false);
  const recognitionRef = useRef<any>(null);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const SpeechRec =
      (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
    setSpeechSupported(Boolean(SpeechRec));
  }, []);

  const stopListening = useCallback(() => {
    try {
      recognitionRef.current?.stop?.();
    } catch {}
    setIsListening(false);
  }, []);

  useEffect(() => {
    if (!isOpen) {
      stopListening();
    }
  }, [isOpen, stopListening]);

  const startListening = () => {
    if (typeof window === 'undefined') return;
    const SpeechRec =
      (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
    if (!SpeechRec) {
      setStatusNote('Microphone dictation is unavailable in this browser — tap a craving or type below.');
      return;
    }

    try {
      const rec = new SpeechRec();
      rec.lang = 'en-US';
      rec.interimResults = true;
      rec.maxAlternatives = 1;
      recognitionRef.current = rec;

      rec.onstart = () => {
        setIsListening(true);
        setStatusNote('Listening... speak naturally about dishes, spice, or budget');
      };

      rec.onresult = (event: any) => {
        let text = '';
        for (let i = 0; i < event.results.length; i++) {
          text += event.results[i][0]?.transcript || '';
        }
        setTranscript(text.trim());
      };

      rec.onerror = () => {
        setIsListening(false);
        setStatusNote('Could not capture audio — you can type or tap a quick voice craving below.');
      };

      rec.onend = () => {
        setIsListening(false);
      };

      rec.start();
    } catch {
      setIsListening(false);
      setStatusNote('Microphone unavailable — type or select a quick voice craving below.');
    }
  };

  const handleSeePicks = async () => {
    const query = transcript.trim();
    if (!query) return;
    stopListening();
    onClose();
    await onSubmitQuery(query);
  };

  if (!isOpen) return null;

  return (
    <div
      role="dialog"
      aria-label="Voice ordering assistant"
      className="fixed inset-0 z-[100] flex items-center justify-center p-0 sm:p-6 bg-[#171321]/55 backdrop-blur-md animate-in fade-in duration-200"
    >
      <div className="relative w-full h-full sm:h-auto sm:max-h-[90vh] sm:max-w-[440px] sm:rounded-[32px] overflow-hidden shadow-2xl border border-white/60 bg-gradient-to-b from-[#F5ECFF] via-[#FDF2F8] to-[#FFE7EC] text-[#171321] flex flex-col justify-between p-6">
        {/* Top Controls matching Design 03 */}
        <div className="flex items-center justify-between">
          <button
            type="button"
            onClick={() => {
              stopListening();
              onClose();
            }}
            aria-label="Close voice ordering"
            className="w-10 h-10 rounded-full bg-white/90 hover:bg-white shadow-sm border border-purple-100 flex items-center justify-center text-[#171321] cursor-pointer transition-transform active:scale-95"
          >
            <X className="w-4 h-4" />
          </button>

          <div className="text-center">
            <h3 className="text-base font-bold tracking-tight text-[#171321]">Voice chat</h3>
            <p className="text-[11px] font-medium text-[#6E657E]">AI-powered ordering</p>
          </div>

          <button
            type="button"
            onClick={() => {
              onClose();
              openCart();
            }}
            aria-label="Open cart"
            className="relative w-10 h-10 rounded-full bg-white/90 hover:bg-white shadow-sm border border-purple-100 flex items-center justify-center text-[#171321] cursor-pointer transition-transform active:scale-95"
          >
            <ShoppingBag className="w-4 h-4" />
            {itemCount > 0 && (
              <span className="absolute -top-1 -right-1 min-w-[18px] h-[18px] px-1 rounded-full bg-[#DB3F59] text-white text-[10px] font-bold flex items-center justify-center">
                {itemCount}
              </span>
            )}
          </button>
        </div>

        {/* Center Orb + Live Transcript */}
        <div className="my-auto py-4 flex flex-col items-center text-center space-y-5">
          <button
            type="button"
            onClick={isListening ? stopListening : startListening}
            aria-label={isListening ? 'Stop voice listening' : 'Start voice listening'}
            className={`relative w-44 h-44 rounded-full mylapore-orb cursor-pointer transition-transform duration-300 ${
              isListening ? 'scale-105 ring-8 ring-orange-300/40 animate-pulse' : 'hover:scale-[1.03]'
            }`}
          />

          <div className="space-y-1.5 max-w-xs">
            <h4 className="text-xl font-bold tracking-tight text-[#171321]">
              {transcript ? "Here's what I heard" : isListening ? 'Listening...' : 'Tell me your craving'}
            </h4>
            <p className="text-sm text-[#4D445E] leading-snug">
              {transcript || statusNote}
            </p>
          </div>

          {/* Match / Action Card */}
          {transcript.trim() ? (
            <div className="w-full rounded-2xl bg-white/95 border border-white p-3.5 shadow-md flex items-center justify-between gap-3 text-left">
              <div className="flex items-center gap-3 min-w-0">
                <div className="w-10 h-10 rounded-xl bg-[#171321] text-amber-200 flex items-center justify-center shrink-0">
                  <Sparkles className="w-4 h-4" />
                </div>
                <div className="min-w-0">
                  <p className="text-xs font-bold text-[#171321] truncate">Ready to ask Concierge</p>
                  <p className="text-[11px] text-[#6E657E] truncate">&ldquo;{transcript}&rdquo;</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => void handleSeePicks()}
                className="px-4 py-2 rounded-full bg-[#171321] hover:bg-[#2A233B] text-white text-xs font-bold shrink-0 cursor-pointer flex items-center gap-1"
              >
                <span>See picks</span>
                <ArrowRight className="w-3.5 h-3.5" />
              </button>
            </div>
          ) : (
            <div className="w-full space-y-2">
              <div className="flex flex-wrap justify-center gap-1.5">
                {SAMPLE_VOICE_CRAVINGS.map((sample) => (
                  <button
                    key={sample}
                    type="button"
                    onClick={() => setTranscript(sample)}
                    className="text-[11px] font-medium px-3 py-1.5 rounded-full bg-white/85 hover:bg-white text-[#2F283D] border border-purple-100 shadow-2xs transition-colors cursor-pointer"
                  >
                    {sample}
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Keyboard fallback input for instant accessibility */}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void handleSeePicks();
            }}
            className="w-full flex items-center gap-2 bg-white/90 rounded-full px-3.5 py-1.5 border border-purple-100 shadow-xs"
          >
            <Volume2 className="w-4 h-4 text-[#EA7B4D] shrink-0" />
            <input
              type="text"
              value={transcript}
              onChange={(e) => setTranscript(e.target.value)}
              placeholder={speechSupported ? 'Or type your craving here...' : 'Type your craving here...'}
              className="flex-1 bg-transparent text-xs text-[#171321] placeholder:text-[#8E849F] focus:outline-none py-1.5"
            />
          </form>
        </div>

        {/* Bottom Action Controls */}
        <div className="flex items-center justify-center gap-6 pt-2">
          <button
            type="button"
            onClick={() => {
              stopListening();
              onClose();
              onOpenTextChat?.();
            }}
            title="Switch to text chat"
            aria-label="Switch to text chat"
            className="w-12 h-12 rounded-full bg-white shadow-sm border border-purple-100 flex items-center justify-center text-[#171321] hover:scale-105 transition-transform cursor-pointer"
          >
            <MessageCircle className="w-5 h-5" />
          </button>

          <button
            type="button"
            onClick={isListening ? stopListening : startListening}
            aria-label={isListening ? 'Stop microphone' : 'Start microphone'}
            className={`w-16 h-16 rounded-full mylapore-mic-btn text-white flex items-center justify-center cursor-pointer transition-transform active:scale-95 ${
              isListening ? 'ring-4 ring-orange-300/60 scale-105' : 'hover:scale-105'
            }`}
          >
            {isListening ? <MicOff className="w-6 h-6" /> : <Mic className="w-6 h-6" />}
          </button>

          <button
            type="button"
            onClick={() => void handleSeePicks()}
            disabled={!transcript.trim()}
            title="Find matching dishes"
            aria-label="Find matching dishes"
            className="w-12 h-12 rounded-full bg-white shadow-sm border border-purple-100 flex items-center justify-center text-[#171321] disabled:opacity-40 hover:scale-105 transition-transform cursor-pointer"
          >
            <ArrowRight className="w-5 h-5" />
          </button>
        </div>
      </div>
    </div>
  );
};
