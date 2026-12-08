'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useCart } from '@/context/CartContext';
import { useAuth } from '@/context/AuthContext';
import { useLocation } from '@/context/LocationContext';
import { useTheme } from '@/context/ThemeContext';
import { MapPin, Search, ShoppingBag, Sun, Moon, User as UserIcon, X } from 'lucide-react';

export default function Header() {
  const router = useRouter();
  const pathname = usePathname();
  const { itemCount, openCart } = useCart();
  const { user, logout } = useAuth();
  const { location, openModal } = useLocation();
  const { resolvedTheme, toggleTheme } = useTheme();
  const [searchQuery, setSearchQuery] = useState('');
  const [mobileSearchOpen, setMobileSearchOpen] = useState(false);

  const handleSearch = (e: React.FormEvent) => {
    e.preventDefault();
    if (searchQuery.trim()) {
      router.push(`/?search=${encodeURIComponent(searchQuery.trim())}`);
      setMobileSearchOpen(false);
    }
  };

  return (
    <header className="sticky top-0 z-40 bg-white/80 dark:bg-[#1B1726]/90 backdrop-blur-xl border-b border-purple-100/80 dark:border-border shadow-[0_4px_24px_-12px_rgba(23,19,33,0.1)] transition-colors duration-200">
      <div className="max-w-7xl 3xl:max-w-ultrawide mx-auto px-4 sm:px-6 lg:px-8">
        <div className="flex items-center justify-between h-16 sm:h-[72px] gap-3">
          {/* Left: Signature Mini Orb + Brand */}
          <Link href="/" className="flex items-center gap-2.5 shrink min-w-0 group" aria-label="Mylapore Express Home">
            <div className="w-9 h-9 rounded-full mylapore-orb-sm shrink-0 transition-transform group-hover:scale-105" />
            <div className="flex flex-col min-w-0">
              <span className="font-extrabold text-base sm:text-lg tracking-tight text-foreground leading-none truncate">
                Mylapore
              </span>
              <span className="text-[9px] tracking-widest uppercase font-bold text-[#EA7B4D] mt-0.5 truncate">
                AI Culinary Agent
              </span>
            </div>
          </Link>

          {/* Center Navigation Pill Switcher (Design 05) */}
          <nav
            aria-label="Primary navigation"
            className="hidden md:flex items-center gap-1 p-1 rounded-full bg-white dark:bg-surface border border-purple-100/90 dark:border-border shadow-xs"
          >
            <Link
              href="/"
              className={`px-4 py-1.5 rounded-full text-xs font-bold transition-all ${
                pathname === '/'
                  ? 'bg-[#171321] text-white shadow-xs'
                  : 'text-[#4D445E] dark:text-foreground hover:bg-purple-50 dark:hover:bg-surface-muted'
              }`}
            >
              Order
            </Link>
            <Link
              href="/orders"
              className={`px-4 py-1.5 rounded-full text-xs font-bold transition-all ${
                pathname.startsWith('/orders')
                  ? 'bg-[#171321] text-white shadow-xs'
                  : 'text-[#4D445E] dark:text-foreground hover:bg-purple-50 dark:hover:bg-surface-muted'
              }`}
            >
              Past orders
            </Link>
            <Link
              href="/#favorites"
              className="px-4 py-1.5 rounded-full text-xs font-bold text-[#4D445E] dark:text-foreground hover:bg-purple-50 dark:hover:bg-surface-muted transition-all"
            >
              Favourites
            </Link>
            <Link
              href="/?tab=offers#offers"
              className="px-4 py-1.5 rounded-full text-xs font-bold text-[#4D445E] dark:text-foreground hover:bg-purple-50 dark:hover:bg-surface-muted transition-all"
            >
              Offers
            </Link>
          </nav>

          {/* Compact Desktop Search */}
          <form onSubmit={handleSearch} className="flex-1 min-w-[160px] max-w-[230px] hidden lg:block">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-muted-foreground absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                placeholder="Search dishes..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="w-full pl-8 pr-3 py-1.5 text-xs bg-[#FAF6FE] dark:bg-surface-muted border border-purple-100 dark:border-border rounded-full text-foreground focus:outline-none focus:border-accent placeholder:text-muted-foreground transition-all"
              />
            </div>
          </form>

          {/* Right Pill Controls (Design 05) */}
          <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
            <button
              onClick={() => setMobileSearchOpen(!mobileSearchOpen)}
              className="lg:hidden p-2 text-muted-foreground hover:text-foreground transition-colors w-9 h-9 flex items-center justify-center rounded-full bg-white dark:bg-surface border border-purple-100 dark:border-border cursor-pointer"
              aria-label="Toggle search input"
            >
              <Search className="w-4 h-4" />
            </button>

            <button
              onClick={openModal}
              className="hidden sm:flex items-center gap-1.5 px-3 py-1.5 rounded-full border border-purple-100 dark:border-border bg-white dark:bg-surface hover:border-accent text-xs font-semibold text-foreground transition-all cursor-pointer shadow-2xs"
              aria-label="Set delivery location"
            >
              <MapPin className="w-3.5 h-3.5 text-[#EA7B4D] shrink-0" />
              <span className="truncate max-w-[130px]">
                Deliver to {location.city || 'Your Area'}
              </span>
            </button>

            <button
              onClick={toggleTheme}
              title={`Switch to ${resolvedTheme === 'dark' ? 'Light' : 'Dark'} Mode`}
              aria-label={`Switch to ${resolvedTheme === 'dark' ? 'Light' : 'Dark'} Mode`}
              className="p-2 text-muted-foreground hover:text-foreground transition-colors w-9 h-9 flex items-center justify-center rounded-full bg-white dark:bg-surface border border-purple-100 dark:border-border cursor-pointer"
            >
              {resolvedTheme === 'dark' ? (
                <Sun className="w-4 h-4 text-accent" />
              ) : (
                <Moon className="w-4 h-4" />
              )}
            </button>

            {/* Cart Button */}
            <button
              onClick={openCart}
              className="relative w-9 h-9 flex items-center justify-center rounded-full bg-white dark:bg-surface border border-purple-100 dark:border-border text-foreground hover:border-accent transition-all cursor-pointer shadow-2xs"
              title="View Cart"
              aria-label={`View Cart, ${itemCount} ${itemCount === 1 ? 'item' : 'items'}`}
            >
              <ShoppingBag className="w-4 h-4" />
              {itemCount > 0 && (
                <span className="absolute -top-1 -right-1 min-w-[18px] h-[18px] px-1 bg-[#DB3F59] text-white text-[10px] font-bold rounded-full flex items-center justify-center shadow-xs">
                  {itemCount}
                </span>
              )}
            </button>

            {/* Staff KDS */}
            {user && ['SUPER_ADMIN', 'RESTAURANT_ADMIN', 'KITCHEN_MANAGER'].includes(user.role) && (
              <Link
                href="/admin"
                className="hidden md:inline-flex px-3 py-1.5 bg-[#171321] text-white text-xs font-bold rounded-full hover:opacity-90 transition-opacity"
              >
                Kitchen KDS
              </Link>
            )}

            {/* Auth / User Avatar */}
            {user ? (
              <div className="flex items-center gap-1.5">
                <Link
                  href="/profile"
                  className="flex items-center gap-1.5 text-xs font-bold text-[#171321] bg-gradient-to-tr from-purple-200 to-pink-200 hover:opacity-90 px-3 py-1.5 rounded-full shadow-2xs"
                  title="Profile"
                >
                  <UserIcon className="w-3.5 h-3.5" />
                  <span className="hidden sm:inline">{user.name.split(' ')[0]}</span>
                </Link>
                <button
                  onClick={logout}
                  className="text-xs text-muted-foreground hover:text-destructive font-semibold hidden sm:inline-block px-2 py-1.5 cursor-pointer"
                >
                  Sign Out
                </button>
              </div>
            ) : (
              <div className="flex items-center gap-1.5">
                <Link
                  href="/auth/login"
                  className="text-xs font-bold text-foreground hover:text-accent transition-colors px-3 py-1.5 rounded-full bg-white dark:bg-surface border border-purple-100 dark:border-border flex items-center gap-1"
                  title="Sign In"
                >
                  <UserIcon className="w-3.5 h-3.5 sm:hidden" />
                  <span className="hidden sm:inline">Sign In</span>
                </Link>
                <Link
                  href="/auth/register"
                  className="hidden sm:inline-flex items-center px-3.5 py-1.5 bg-[#171321] hover:bg-[#29223B] text-white text-xs font-bold rounded-full shadow-xs transition-all active:scale-[0.98] shrink-0"
                >
                  Create Account
                </Link>
              </div>
            )}
          </div>
        </div>

        {/* Expandable Search Bar */}
        {mobileSearchOpen && (
          <div className="lg:hidden pb-3 pt-1 animate-in fade-in slide-in-from-top-2">
            <form onSubmit={handleSearch} className="relative">
              <Search className="w-4 h-4 text-muted-foreground absolute left-3.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                autoFocus
                placeholder="Search dishes, sweets, batters..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="w-full pl-10 pr-10 py-2 text-sm bg-surface border border-border rounded-full text-foreground focus:outline-none focus:border-accent"
              />
              <button
                type="button"
                onClick={() => setMobileSearchOpen(false)}
                className="p-2 text-muted-foreground hover:text-foreground absolute right-2 top-1/2 -translate-y-1/2"
              >
                <X className="w-4 h-4" />
              </button>
            </form>
          </div>
        )}
      </div>
    </header>
  );
}
