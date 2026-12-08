'use client';

import React, { useState } from 'react';
import { MenuItemCardData } from './chat.types';
import { Flame, Snowflake, Info, Plus, Check, ShoppingBag, Sparkles } from 'lucide-react';
import { useCart } from '@/context/CartContext';
import { useToast } from '@/context/ToastContext';

interface MenuItemCardProps {
  item: MenuItemCardData;
  onViewDetails: (item: MenuItemCardData) => void;
}

export const MenuItemCard: React.FC<MenuItemCardProps> = ({ item, onViewDetails }) => {
  const { addItem, cart, openCart } = useCart();
  const { success, error: toastError } = useToast();
  const [isAdding, setIsAdding] = useState(false);
  const [isAdded, setIsAdded] = useState(false);

  const inCartQty = (cart?.items || [])
    .filter((i: any) => i.menuItemId === item.id || i.slug === item.slug)
    .reduce((sum: number, i: any) => sum + (Number(i.quantity) || 0), 0);

  const handleAddToCart = async (e: React.MouseEvent) => {
    e.stopPropagation();
    try {
      setIsAdding(true);
      setIsAdded(true);
      success?.('Added to Cart', `${item.name} (${item.priceFormatted})`);
      const priceVal = item.priceMinor
        ? item.priceMinor / 100
        : parseFloat(item.priceFormatted?.replace(/[^0-9.]/g, '') || '0');

      await addItem({
        menuItemId: item.id,
        quantity: 1,
        name: item.name,
        price: priceVal,
        image: item.imageUrl,
        spiceLevel: item.spiceLevel
      }, false);

      setTimeout(() => setIsAdded(false), 2000);
    } catch (err) {
      setIsAdded(false);
      console.error('Error adding to cart:', err);
      toastError?.('Could not add to cart', err instanceof Error ? err.message : 'Please try again.');
    } finally {
      setIsAdding(false);
    }
  };

  return (
    <div className="flex flex-col bg-white rounded-3xl border border-purple-100/90 overflow-hidden shadow-[0_8px_24px_-10px_rgba(23,19,33,0.1)] hover:shadow-[0_14px_30px_-10px_rgba(23,19,33,0.16)] transition-all duration-200 w-[240px] flex-shrink-0 p-3 justify-between gap-2.5">
      {/* Header Row: Name + Category/Match */}
      <div className="space-y-1.5">
        <div className="flex items-start justify-between gap-1.5">
          <h4 className="font-bold text-sm text-[#171321] line-clamp-1 leading-snug">
            {item.name}
          </h4>
          {inCartQty > 0 ? (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                openCart();
              }}
              className="flex items-center gap-1 text-[10px] font-bold bg-emerald-600 hover:bg-emerald-700 text-white px-2 py-0.5 rounded-full shadow-2xs shrink-0 cursor-pointer"
              title="Open Cart Drawer"
            >
              <ShoppingBag className="w-2.5 h-2.5" /> {inCartQty} in cart
            </button>
          ) : (
            <span className="text-[10px] font-semibold bg-[#F8F3FC] text-[#4C4261] px-2 py-0.5 rounded-full shrink-0 border border-purple-100">
              {item.categoryName}
            </span>
          )}
        </div>

        {/* Bold Price & Meta Pills */}
        <div className="flex items-center justify-between gap-2">
          <span className="text-lg font-extrabold text-[#171321] tracking-tight leading-none">
            {item.priceFormatted}
          </span>
          {item.orderCountBadge && (
            <span className="text-[10px] font-bold text-[#EA7B4D] bg-orange-50 px-2 py-0.5 rounded-full">
              {item.orderCountBadge}
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {item.isBlastChilled && (
            <span className="inline-flex items-center gap-1 text-[10px] font-semibold bg-[#F7F4FB] text-[#4A415D] px-2 py-0.5 rounded-full border border-purple-100">
              <Snowflake className="w-2.5 h-2.5 text-sky-600" /> Blast-Chilled
            </span>
          )}
          <span className="inline-flex items-center gap-1 text-[10px] font-bold bg-[#171321] text-white px-2 py-0.5 rounded-full">
            <Sparkles className="w-2.5 h-2.5 text-amber-300" />
            <Flame className="w-2.5 h-2.5 text-orange-400" />
            {(item.spiceLevel || 'MEDIUM').replace(/_/g, ' ')}
          </span>
        </div>
      </div>

      {/* Rounded Dish Photo Container matching Design 02/05 */}
      <div className="relative h-28 w-full rounded-2xl bg-[#FDF4F9] overflow-hidden border border-purple-50">
        {item.imageUrl ? (
          <img
            src={item.imageUrl}
            alt={item.name}
            className="w-full h-full object-cover"
            loading="lazy"
          />
        ) : (
          <div className="w-full h-full flex items-center justify-center text-3xl">
            🍲
          </div>
        )}
      </div>

      <p className="text-[11px] text-[#6E657E] line-clamp-1 leading-snug">
        {item.description}
      </p>

      {/* Dual Action Pills: Details & Add to cart */}
      <div className="grid grid-cols-2 gap-1.5 pt-0.5">
        <button
          type="button"
          onClick={() => onViewDetails(item)}
          className="py-2 px-2 rounded-full text-xs font-semibold bg-white hover:bg-[#FAF6FE] text-[#171321] border border-purple-200 transition-all duration-200 flex items-center justify-center gap-1 active:scale-95 cursor-pointer"
        >
          <Info className="w-3 h-3" /> Details
        </button>

        <button
          type="button"
          onClick={handleAddToCart}
          disabled={isAdding}
          className={`py-2 px-2 rounded-full text-xs font-bold transition-all duration-200 flex items-center justify-center gap-1 active:scale-95 shadow-2xs cursor-pointer ${
            isAdded
              ? 'bg-emerald-600 text-white'
              : 'bg-[#171321] hover:bg-[#2A223D] text-white'
          } disabled:opacity-50`}
        >
          {isAdded ? (
            <>
              <Check className="w-3.5 h-3.5 text-white" /> Added
            </>
          ) : isAdding ? (
            <span className="w-3.5 h-3.5 border-2 border-white/60 border-t-white rounded-full animate-spin" />
          ) : (
            <>
              <Plus className="w-3.5 h-3.5" /> Add
            </>
          )}
        </button>
      </div>
    </div>
  );
};

export default MenuItemCard;
