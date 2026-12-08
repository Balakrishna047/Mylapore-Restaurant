'use client';

import React, { useState, useEffect, useRef, Suspense } from 'react';
import Link from 'next/link';
import { useSearchParams, useRouter } from 'next/navigation';
import { api } from '@/lib/api';
import { useChat } from '@/context/ChatContext';
import { useCart } from '@/context/CartContext';
import { useToast } from '@/context/ToastContext';
import CategoryNav from '@/components/CategoryNav';
import DishCard from '@/components/DishCard';
import SmartCartSidebar from '@/components/SmartCartSidebar';
import ChatMessageList from '@/components/chatbot/ChatMessageList';
import { DishCardSkeleton } from '@/components/ui/Skeleton';
import {
  ArrowRight,
  Mic,
  Send,
  Sparkles,
  Headphones,
  RotateCcw,
  Tag,
  Leaf,
  Flame,
  Clock,
  RefreshCw,
  UtensilsCrossed,
  Gift
} from 'lucide-react';
import { MenuItemDto, MenuCategoryDto } from '@mylapore/shared-types';

const CRAVING_SUGGESTIONS = [
  { label: 'Order favorites', prompt: 'Show most ordered Mylapore favorite dishes', icon: RefreshCw, tone: 'text-orange-600 bg-orange-50' },
  { label: 'Healthy & Vegan', prompt: 'Show vegan options', icon: Leaf, tone: 'text-emerald-600 bg-emerald-50' },
  { label: 'Dosa & Tiffin', prompt: 'Show dishes in Batters', icon: UtensilsCrossed, tone: 'text-amber-600 bg-amber-50' },
  { label: 'Under 15 min', prompt: 'Show ready blast-chilled meals under $12', icon: Clock, tone: 'text-purple-600 bg-purple-50' },
  { label: 'Spicy curries', prompt: 'Show spicy South Indian curries', icon: Flame, tone: 'text-rose-600 bg-rose-50' },
  { label: 'Jain specials', prompt: 'Show Jain options', icon: Sparkles, tone: 'text-indigo-600 bg-indigo-50' },
  { label: 'Under $12', prompt: 'Show dishes under $12', icon: Tag, tone: 'text-teal-600 bg-teal-50' },
  { label: 'Surprise me', prompt: 'Recommend chef signature South Indian combo', icon: Gift, tone: 'text-pink-600 bg-pink-50' }
];

const REFINEMENT_CHIPS = [
  { label: 'Make it spicier', prompt: 'Show hotter or spicier South Indian dishes' },
  { label: 'Vegan only', prompt: 'Show vegan options' },
  { label: 'Cheaper options', prompt: 'Show budget friendly dishes under $11' },
  { label: 'Surprise me', prompt: 'Recommend a popular dish pairing with dessert' }
];

function HomeContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const searchParam = searchParams.get('search') || '';
  const activeTab = searchParams.get('tab') || '';
  const initialCategory = searchParams.get('category') || 'all';

  const [categories, setCategories] = useState<MenuCategoryDto[]>([]);
  const [activeCategory, setActiveCategory] = useState<string>(initialCategory);
  const [dishes, setDishes] = useState<MenuItemDto[]>([]);
  const [loading, setLoading] = useState(true);
  const [cravingInput, setCravingInput] = useState('');
  const [inlineInput, setInlineInput] = useState('');

  const conversationSectionRef = useRef<HTMLDivElement>(null);

  const {
    messages,
    isLoading: chatLoading,
    error: chatError,
    isExecutiveMode,
    isConnectingExecutive,
    prewarmSession,
    sendMessage,
    selectCategory,
    viewItemDetail,
    setSelectedItemDetail,
    connectExecutive,
    disconnectExecutive,
    resetChat,
    openVoice
  } = useChat();

  const { applyCoupon, appliedCoupon } = useCart();
  const toast = useToast();

  useEffect(() => {
    prewarmSession();
  }, [prewarmSession]);

  useEffect(() => {
    let isMounted = true;
    async function loadData() {
      try {
        setLoading(true);
        const [cats, items] = await Promise.all([
          api.getCategories(),
          api.getMenuItems({
            category: activeCategory !== 'all' ? activeCategory : undefined,
            search: searchParam || undefined
          })
        ]);
        if (isMounted) {
          if (cats) setCategories(cats);
          if (items) setDishes(items);
        }
      } catch (err) {
        console.error('Failed to load menu items:', err);
      } finally {
        if (isMounted) setLoading(false);
      }
    }
    loadData();
    return () => {
      isMounted = false;
    };
  }, [activeCategory, searchParam]);

  const sendPromptFromHome = async (text: string) => {
    const trimmed = text.trim();
    if (!trimmed) return;
    conversationSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    await sendMessage(trimmed);
  };

  const handleHeroSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = cravingInput.trim();
    if (!trimmed || chatLoading) return;
    setCravingInput('');
    await sendPromptFromHome(trimmed);
  };

  const handleInlineSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = inlineInput.trim();
    if (!trimmed || chatLoading) return;
    setInlineInput('');
    await sendMessage(trimmed);
  };

  const customerFavorites = dishes.filter((d) =>
    ['500+ ordered', '1,000+ ordered'].includes(d.orderCountBadge || '')
  );
  const kootuAndPoriyal = dishes.filter(
    (d) =>
      d.slug.includes('kootu') ||
      d.slug.includes('poriyal') ||
      d.slug.includes('usili') ||
      d.slug.includes('kara-kari') ||
      d.slug.includes('guttivankaya')
  );
  const sambarAndRasam = dishes.filter(
    (d) =>
      d.slug.includes('sambar') ||
      d.slug.includes('rasam') ||
      d.categoryName === 'Sambar' ||
      d.categoryName === 'Rasam'
  );
  const dessertsAndSweets = dishes.filter(
    (d) =>
      d.slug.includes('payasam') ||
      d.slug.includes('halwa') ||
      d.slug.includes('pak') ||
      d.slug.includes('kesari') ||
      d.categoryName === 'Desserts'
  );
  const refreshingBeverages = dishes.filter(
    (d) =>
      d.slug.includes('lassi') ||
      d.slug.includes('coffee') ||
      d.slug.includes('buttermilk') ||
      d.slug.includes('rose-milk') ||
      d.categoryName === 'Beverages'
  );
  const breakfastTiffin = dishes.filter(
    (d) =>
      d.categoryName === 'Batters' ||
      d.slug.includes('pongal') ||
      d.slug.includes('khichdi') ||
      d.slug.includes('batter')
  );

  return (
    <div className="min-h-screen w-full max-w-full overflow-x-hidden pb-16 sm:pb-8">
      {/* Main Agent-First Desktop + Responsive Workspace (Design 01 + 02 + 04 + 05) */}
      <div className="max-w-7xl 3xl:max-w-ultrawide mx-auto px-4 sm:px-6 lg:px-8 pt-6 space-y-8">
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* Left / Main Workspace */}
          <div className="lg:col-span-8 space-y-6">
            {/* Craving Hero Card (Designs 01 & 05) */}
            <section
              aria-label="Tell me your craving"
              className="bg-white/95 dark:bg-surface backdrop-blur-xl rounded-[32px] border border-white/80 dark:border-border shadow-[0_24px_60px_-20px_rgba(23,19,33,0.12)] p-6 sm:p-8"
            >
              <div className="flex flex-col md:flex-row items-center gap-6 sm:gap-8">
                {/* Interactive Glowing 3D Orb */}
                <button
                  type="button"
                  onClick={openVoice}
                  aria-label="Tap orb to start voice ordering"
                  className="w-32 h-32 sm:w-40 sm:h-40 rounded-full mylapore-orb shrink-0 cursor-pointer hover:scale-105 active:scale-95 transition-transform duration-300"
                />

                {/* Prompt Copy + Input + Quick Craving Chips */}
                <div className="flex-1 w-full space-y-4 text-center md:text-left">
                  <div className="inline-flex items-center gap-2 text-xs font-semibold text-[#6E657E] dark:text-muted-foreground">
                    <span className="w-2 h-2 rounded-full bg-[#EA7B4D]" />
                    <span>AI-powered ordering · click the orb to talk</span>
                  </div>

                  <h1 className="text-2xl sm:text-4xl font-extrabold tracking-tight leading-[1.1] text-[#171321] dark:text-foreground">
                    Hey! Tell me your craving,{' '}
                    <span className="text-[#8E6C88] dark:text-accent">I&apos;ll handle the rest</span>
                  </h1>

                  <p className="text-xs sm:text-sm text-[#6E657E] dark:text-muted-foreground max-w-xl">
                    Describe a mood, dietary tag or budget. Agent finds authentic blast-chilled South
                    Indian dishes and fills your cart.
                  </p>

                  {/* Craving Input Pill + Glowing Mic */}
                  <form onSubmit={handleHeroSubmit} className="flex items-center gap-2.5">
                    <div className="flex-1 flex items-center gap-2 px-4 py-2 rounded-full bg-[#FAF6FE] dark:bg-surface-muted border border-purple-100 dark:border-border focus-within:ring-2 focus-within:ring-purple-300/70 transition-all shadow-2xs">
                      <Sparkles className="w-4 h-4 text-[#C084FC] shrink-0" />
                      <input
                        type="text"
                        value={cravingInput}
                        onChange={(e) => setCravingInput(e.target.value)}
                        placeholder="Something spicy under $15..."
                        aria-label="Tell me your craving"
                        className="flex-1 bg-transparent text-xs sm:text-sm text-[#171321] dark:text-foreground placeholder:text-[#8E849F] focus:outline-none py-1.5"
                      />
                      <button
                        type="submit"
                        disabled={!cravingInput.trim() || chatLoading}
                        aria-label="Send craving prompt"
                        className="w-8 h-8 rounded-full bg-[#171321] hover:bg-[#2A223D] text-white flex items-center justify-center disabled:opacity-35 cursor-pointer transition-all shrink-0"
                      >
                        <Send className="w-3.5 h-3.5" />
                      </button>
                    </div>

                    <button
                      type="button"
                      onClick={openVoice}
                      title="Order by voice"
                      aria-label="Open voice ordering"
                      className="w-11 h-11 rounded-full mylapore-mic-btn text-white flex items-center justify-center shrink-0 cursor-pointer hover:scale-105 active:scale-95 transition-transform"
                    >
                      <Mic className="w-5 h-5" />
                    </button>
                  </form>

                  {/* Quick Suggestions (Design 01 & 05) */}
                  <div className="flex flex-wrap items-center justify-center md:justify-start gap-2 pt-1">
                    {CRAVING_SUGGESTIONS.map((chip) => {
                      const IconComp = chip.icon;
                      return (
                        <button
                          key={chip.label}
                          type="button"
                          onClick={() => void sendPromptFromHome(chip.prompt)}
                          disabled={chatLoading}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-white dark:bg-surface-muted hover:bg-[#FAF6FE] border border-purple-100 dark:border-border text-[11px] font-semibold text-[#171321] dark:text-foreground shadow-2xs transition-all active:scale-95 cursor-pointer disabled:opacity-50"
                        >
                          <span className={`w-4 h-4 rounded-full flex items-center justify-center ${chip.tone}`}>
                            <IconComp className="w-2.5 h-2.5" />
                          </span>
                          <span>{chip.label}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>
            </section>

            {/* Offers Banner when Offers nav selected (or accessible anytime) */}
            {activeTab === 'offers' && (
              <section
                id="offers"
                className="rounded-[28px] p-5 text-white flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 shadow-lg"
                style={{
                  background: 'linear-gradient(135deg, #171321 0%, #2B2142 60%, #593241 100%)'
                }}
              >
                <div className="space-y-1">
                  <span className="text-[10px] font-bold uppercase tracking-widest text-amber-300">
                    Active Mylapore Express Offers
                  </span>
                  <h2 className="text-lg font-bold">
                    Save 15% with MYLAPORE15 or $5 off with WELCOME5
                  </h2>
                  <p className="text-xs text-white/80">
                    Plus automatic free blast-chilled delivery on orders of $45+.
                  </p>
                </div>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      applyCoupon('MYLAPORE15');
                      toast.success('MYLAPORE15 Applied', '15% discount active in your cart.');
                    }}
                    className="px-4 py-2 rounded-full bg-white text-[#171321] text-xs font-bold cursor-pointer hover:bg-amber-50"
                  >
                    {appliedCoupon === 'MYLAPORE15' ? '✓ MYLAPORE15 Active' : 'Apply MYLAPORE15'}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      applyCoupon('WELCOME5');
                      toast.success('WELCOME5 Applied', '$5 discount active in your cart.');
                    }}
                    className="px-4 py-2 rounded-full bg-white/15 hover:bg-white/25 text-white text-xs font-bold border border-white/25 cursor-pointer"
                  >
                    {appliedCoupon === 'WELCOME5' ? '✓ WELCOME5 Active' : 'Apply WELCOME5'}
                  </button>
                </div>
              </section>
            )}

            {/* Embedded Live Conversation with Agent Card (Designs 02 & 05) */}
            <section
              ref={conversationSectionRef}
              aria-label="Conversation with Agent"
              className="bg-white/95 dark:bg-surface backdrop-blur-xl rounded-[32px] border border-white/80 dark:border-border shadow-[0_24px_60px_-20px_rgba(23,19,33,0.1)] overflow-hidden"
            >
              {/* Conversation Header */}
              <div className="px-5 py-3.5 border-b border-purple-100 dark:border-border flex flex-wrap items-center justify-between gap-2 bg-white/90 dark:bg-surface">
                <div className="flex items-center gap-2.5">
                  <div className="w-8 h-8 rounded-full mylapore-orb-sm shrink-0" />
                  <div>
                    <h2 className="text-sm sm:text-base font-extrabold text-[#171321] dark:text-foreground leading-tight">
                      {isExecutiveMode ? 'Live Customer Executive' : 'Conversation with Agent'}
                    </h2>
                    <p className="text-[11px] font-medium text-[#6E657E] flex items-center gap-1.5">
                      <span className="w-2 h-2 rounded-full bg-emerald-500 inline-block" />
                      {isExecutiveMode
                        ? 'Enhanced Chat Live · Mylapore Support Queue'
                        : 'Online · replies instantly'}
                    </p>
                  </div>
                </div>

                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={openVoice}
                    className="inline-flex items-center gap-1 px-3 py-1.5 rounded-full bg-[#FAF6FE] hover:bg-purple-100/70 text-[#171321] border border-purple-100 text-[11px] font-bold cursor-pointer"
                  >
                    <Mic className="w-3 h-3 text-[#EA7B4D]" />
                    <span>Voice</span>
                  </button>

                  {isExecutiveMode ? (
                    <button
                      type="button"
                      onClick={() => void disconnectExecutive()}
                      className="px-3 py-1.5 rounded-full bg-emerald-700 hover:bg-emerald-800 text-white text-[11px] font-bold cursor-pointer"
                    >
                      Back to AI
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => void connectExecutive()}
                      disabled={isConnectingExecutive}
                      className="inline-flex items-center gap-1 px-3 py-1.5 rounded-full bg-[#171321] hover:bg-[#2A223D] text-white text-[11px] font-bold cursor-pointer disabled:opacity-50"
                    >
                      <Headphones className="w-3 h-3" />
                      <span>{isConnectingExecutive ? 'Connecting...' : 'Live Executive'}</span>
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={() => void resetChat()}
                    title="Restart Conversation"
                    aria-label="Restart Conversation"
                    className="p-1.5 rounded-full hover:bg-purple-50 text-[#6E657E] cursor-pointer"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>

              {/* Messages Feed */}
              <div className="max-h-[460px] flex flex-col overflow-hidden">
                <ChatMessageList
                  messages={messages}
                  isLoading={chatLoading}
                  error={chatError}
                  onSelectCategory={selectCategory}
                  onViewItemDetail={viewItemDetail}
                  onSelectDetailBlock={(detail) => setSelectedItemDetail(detail)}
                  onSelectPrompt={(prompt) => sendMessage(prompt)}
                  onResetChat={resetChat}
                  isExecutiveMode={isExecutiveMode}
                  isConnectingExecutive={isConnectingExecutive}
                  onConnectExecutive={(reason, caseNumber) => void connectExecutive(reason, caseNumber)}
                />
              </div>

              {/* Refinement Chips + Inline Reply Box (Designs 02 & 05) */}
              <div className="px-4 py-3 border-t border-purple-100 dark:border-border bg-white/95 dark:bg-surface space-y-2.5">
                {!isExecutiveMode && (
                  <div className="flex flex-wrap gap-1.5">
                    {REFINEMENT_CHIPS.map((chip) => (
                      <button
                        key={chip.label}
                        type="button"
                        onClick={() => void sendMessage(chip.prompt)}
                        disabled={chatLoading}
                        className="px-3 py-1 rounded-full bg-[#FAF6FE] hover:bg-purple-100/70 border border-purple-100 text-[11px] font-semibold text-[#2D253E] transition-colors cursor-pointer disabled:opacity-50"
                      >
                        {chip.label}
                      </button>
                    ))}
                  </div>
                )}

                <form onSubmit={handleInlineSubmit} className="flex items-center gap-2">
                  <div className="flex-1 flex items-center gap-2 px-3.5 py-1.5 rounded-full bg-[#FAF6FE] dark:bg-surface-muted border border-purple-100 dark:border-border focus-within:ring-2 focus-within:ring-purple-300/60">
                    <input
                      type="text"
                      value={inlineInput}
                      onChange={(e) => setInlineInput(e.target.value)}
                      placeholder={
                        isExecutiveMode
                          ? 'Message your Customer Executive...'
                          : 'Ask Agent to refine dishes, add items to cart, or check allergens...'
                      }
                      disabled={chatLoading}
                      className="flex-1 bg-transparent text-xs sm:text-sm text-[#171321] dark:text-foreground placeholder:text-[#8E849F] focus:outline-none py-1"
                    />
                    <button
                      type="submit"
                      disabled={!inlineInput.trim() || chatLoading}
                      aria-label="Send message to Agent"
                      className="w-7 h-7 rounded-full bg-[#171321] text-white flex items-center justify-center disabled:opacity-35 cursor-pointer"
                    >
                      <Send className="w-3 h-3" />
                    </button>
                  </div>
                </form>
              </div>
            </section>
          </div>

          {/* Right Sticky Smart Cart Sidebar (Designs 04 & 05) */}
          <div className="hidden lg:block lg:col-span-4 lg:sticky lg:top-24">
            <SmartCartSidebar dishes={dishes} />
          </div>
        </div>

        {/* Category Pills Bar for Full Menu Browsing */}
        <div className="rounded-3xl overflow-hidden bg-white/85 dark:bg-surface border border-white/70 dark:border-border shadow-sm">
          <CategoryNav
            categories={categories}
            activeCategory={activeCategory}
            onSelectCategory={(slug) => {
              if (slug === 'all') {
                setActiveCategory('all');
                router.push('/');
              } else {
                router.push(`/category/${slug}`);
              }
            }}
          />
        </div>

        {/* If Search Query Active */}
        {searchParam && (
          <section className="space-y-4" aria-label="Search results">
            <div className="flex items-center justify-between">
              <div>
                <h2 className="font-bold text-xl text-foreground">
                  Search results for &ldquo;{searchParam}&rdquo;
                </h2>
                <p className="text-xs text-muted-foreground">{dishes.length} matching dishes</p>
              </div>
              <Link href="/" className="text-xs font-bold text-[#EA7B4D] hover:underline">
                Clear search
              </Link>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 gap-3 sm:gap-4">
              {dishes.map((dish) => (
                <DishCard key={dish.id} dish={dish as any} />
              ))}
            </div>
          </section>
        )}

        {/* Section 1: Customer Favorites */}
        <section id="favorites" className="space-y-4" aria-label="Customer favorites">
          <div className="flex justify-between items-end">
            <div>
              <h2 className="font-bold text-xl sm:text-2xl text-foreground tracking-tight">
                Customer favorites
              </h2>
              <p className="text-xs text-muted-foreground">
                Our most-ordered authentic South Indian dishes
              </p>
            </div>
          </div>

          {loading ? (
            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 gap-3 sm:gap-4">
              {[...Array(6)].map((_, i) => (
                <DishCardSkeleton key={i} />
              ))}
            </div>
          ) : (
            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 gap-3 sm:gap-4">
              {(customerFavorites.length > 0 ? customerFavorites : dishes)
                .slice(0, 6)
                .map((dish) => (
                  <DishCard key={dish.id} dish={dish as any} />
                ))}
            </div>
          )}
        </section>

        {/* Section 2: Kootu & Poriyal */}
        <section className="space-y-4" aria-label="Kootu and Poriyal">
          <div className="flex justify-between items-end">
            <div>
              <h2 className="font-bold text-xl sm:text-2xl text-foreground tracking-tight">
                Kootu &amp; Poriyal
              </h2>
              <p className="text-xs text-muted-foreground">
                Traditional lentil stews and slow-roasted vegetable dry fries
              </p>
            </div>
            <Link
              href="/category/curries"
              className="text-xs font-bold text-[#171321] dark:text-accent hover:underline flex items-center gap-1"
            >
              <span>View all</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </Link>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 gap-3 sm:gap-4">
            {(kootuAndPoriyal.length > 0 ? kootuAndPoriyal : dishes).slice(0, 6).map((dish) => (
              <DishCard key={dish.id} dish={dish as any} />
            ))}
          </div>
        </section>

        {/* Section 3: Breakfast & Tiffin */}
        <section className="space-y-4" aria-label="Breakfast and tiffin">
          <div className="flex justify-between items-end">
            <div>
              <h2 className="font-bold text-xl sm:text-2xl text-foreground tracking-tight">
                Breakfast &amp; Tiffin
              </h2>
              <p className="text-xs text-muted-foreground">
                Naturally stone-ground idly batter, pongal, and tiffin staples
              </p>
            </div>
            <Link
              href="/category/batters"
              className="text-xs font-bold text-[#171321] dark:text-accent hover:underline flex items-center gap-1"
            >
              <span>View all</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </Link>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 gap-3 sm:gap-4">
            {(breakfastTiffin.length > 0 ? breakfastTiffin : dishes).slice(0, 6).map((dish) => (
              <DishCard key={dish.id} dish={dish as any} />
            ))}
          </div>
        </section>

        {/* Section 4: Sambar & Rasam */}
        <section className="space-y-4" aria-label="Sambar and rasam">
          <div className="flex justify-between items-end">
            <div>
              <h2 className="font-bold text-xl sm:text-2xl text-foreground tracking-tight">
                Authentic Sambar &amp; Rasam
              </h2>
              <p className="text-xs text-muted-foreground">
                Temple-style slow-simmered drumstick sambar, arachuvitta lentil broths &amp; pepper rasam
              </p>
            </div>
            <Link
              href="/category/sambar"
              className="text-xs font-bold text-[#171321] dark:text-accent hover:underline flex items-center gap-1"
            >
              <span>View all</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </Link>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 gap-3 sm:gap-4">
            {(sambarAndRasam.length > 0 ? sambarAndRasam : dishes).slice(0, 6).map((dish) => (
              <DishCard key={dish.id} dish={dish as any} />
            ))}
          </div>
        </section>

        {/* Section 5: Desserts & Beverages */}
        <section className="space-y-4" aria-label="Desserts and beverages">
          <div className="flex justify-between items-end">
            <div>
              <h2 className="font-bold text-xl sm:text-2xl text-foreground tracking-tight">
                Mylapore Sweets &amp; Filter Coffee
              </h2>
              <p className="text-xs text-muted-foreground">
                Paal Payasam, Mysore Pak, Degree Filter Coffee, Mango Lassi &amp; Spiced Buttermilk
              </p>
            </div>
            <Link
              href="/category/desserts"
              className="text-xs font-bold text-[#171321] dark:text-accent hover:underline flex items-center gap-1"
            >
              <span>View all</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </Link>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 gap-3 sm:gap-4">
            {[...dessertsAndSweets.slice(0, 3), ...refreshingBeverages.slice(0, 3)].map((dish) => (
              <DishCard key={dish.id} dish={dish as any} />
            ))}
          </div>
        </section>
      </div>
    </div>
  );
}

export default function HomePage() {
  return (
    <Suspense
      fallback={
        <div className="max-w-7xl 3xl:max-w-ultrawide mx-auto px-4 py-8 grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6 gap-4">
          {[...Array(6)].map((_, i) => (
            <DishCardSkeleton key={i} />
          ))}
        </div>
      }
    >
      <HomeContent />
    </Suspense>
  );
}
