'use client';

import React, { useMemo, useState } from 'react';
import Link from 'next/link';
import { useCart } from '@/context/CartContext';
import { useAuth } from '@/context/AuthContext';
import { useToast } from '@/context/ToastContext';
import {
  Sparkles,
  Check,
  Plus,
  Minus,
  Trash2,
  Clock,
  Lock,
  Tag,
  ShoppingBag
} from 'lucide-react';
import { MenuItemDto } from '@mylapore/shared-types';

interface SmartCartSidebarProps {
  dishes?: MenuItemDto[];
  className?: string;
}

export const SmartCartSidebar: React.FC<SmartCartSidebarProps> = ({
  dishes = [],
  className = ''
}) => {
  const {
    cart,
    itemCount,
    subtotal,
    appliedCoupon,
    applyCoupon,
    removeCoupon,
    addItem,
    updateQuantity,
    removeItem
  } = useCart();
  const { user } = useAuth();
  const toast = useToast();
  const [couponInput, setCouponInput] = useState('');
  const [addingPairing, setAddingPairing] = useState(false);

  const items = cart?.items || [];
  const isFreeDelivery = subtotal >= 45.0;
  const deliveryFee = items.length === 0 ? 0 : isFreeDelivery ? 0 : 4.99;

  const discount =
    appliedCoupon === 'MYLAPORE15'
      ? Number((subtotal * 0.15).toFixed(2))
      : appliedCoupon === 'WELCOME5'
      ? 5.0
      : 0;

  const discountedSubtotal = Math.max(0, subtotal - discount);
  const tax = Number((discountedSubtotal * 0.0825).toFixed(2));
  const total = Number((discountedSubtotal + tax + deliveryFee).toFixed(2));

  // Real menu pairing suggestion not already in the cart (prioritizing beverages/sweets/chutneys)
  const pairingDish = useMemo(() => {
    if (!dishes || dishes.length === 0) return null;
    const inCartIds = new Set(items.map((i: any) => i.menuItemId));
    const candidates = dishes.filter(
      (d) =>
        d.isAvailable !== false &&
        !inCartIds.has(d.id) &&
        ['Beverages', 'Desserts', 'Chutneys', 'Podis'].includes(d.categoryName || '')
    );
    if (candidates.length > 0) return candidates[0];
    return dishes.find((d) => d.isAvailable !== false && !inCartIds.has(d.id)) || null;
  }, [dishes, items]);

  const handleAddPairing = async () => {
    if (!pairingDish || addingPairing) return;
    try {
      setAddingPairing(true);
      toast.success('Added to Cart', `${pairingDish.name} paired with your order.`);
      await addItem(
        {
          menuItemId: pairingDish.id,
          quantity: 1,
          name: pairingDish.name,
          image: pairingDish.image,
          price: pairingDish.basePrice,
          spiceLevel: pairingDish.spiceLevel || 'MEDIUM'
        },
        false
      );
    } catch {
      toast.error('Could not add pairing', 'Please try again.');
    } finally {
      setAddingPairing(false);
    }
  };

  const handleCouponSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const code = couponInput.trim().toUpperCase();
    if (!code) return;
    if (applyCoupon(code)) {
      setCouponInput('');
      toast.success('Coupon Applied', `${code} activated for your cart.`);
    } else {
      toast.error('Invalid Coupon Code', 'Try MYLAPORE15 (15% off) or WELCOME5 ($5 off).');
    }
  };

  return (
    <aside
      aria-label="Smart cart summary"
      className={`bg-white/95 backdrop-blur-xl rounded-[28px] border border-white/80 shadow-[0_20px_50px_-15px_rgba(23,19,33,0.12)] p-5 space-y-4 ${className}`}
    >
      {/* Header matching Design 04 & 05 */}
      <div className="flex items-start justify-between gap-2">
        <div>
          <h2 className="text-lg font-extrabold text-[#171321] tracking-tight">Your cart</h2>
          <p className="text-[11px] font-medium text-[#6E657E]">
            {itemCount} {itemCount === 1 ? 'item' : 'items'} · Freshly blast-chilled
          </p>
        </div>
        <span className="inline-flex items-center gap-1 text-[11px] font-bold text-[#171321] bg-[#FAF6FE] border border-purple-100 px-2.5 py-1 rounded-full shrink-0">
          <Clock className="w-3 h-3 text-[#EA7B4D]" />
          38°F Cold
        </span>
      </div>

      {/* Dark Gradient Optimization Card matching Design 04 & 05 */}
      <div
        className="rounded-2xl p-3.5 text-white space-y-1.5 shadow-md"
        style={{
          background:
            'linear-gradient(135deg, #171321 0%, #241D35 60%, #4E313A 100%)'
        }}
      >
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-bold flex items-center gap-1.5 text-white">
            <Sparkles className="w-3.5 h-3.5 text-amber-300" />
            Agent optimised your order
          </span>
          {!appliedCoupon && items.length > 0 && (
            <button
              type="button"
              onClick={() => {
                applyCoupon('MYLAPORE15');
                toast.success('Best Coupon Applied', 'MYLAPORE15 (15% off) activated.');
              }}
              className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-amber-300/20 hover:bg-amber-300/30 text-amber-200 border border-amber-300/30 cursor-pointer shrink-0"
            >
              Apply MYLAPORE15
            </button>
          )}
        </div>
        <p className="text-[11px] text-white/85 flex items-center gap-1.5">
          <Check className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
          {appliedCoupon
            ? `Best coupon (${appliedCoupon}) applied · saving $${discount.toFixed(2)}`
            : items.length > 0
            ? 'MYLAPORE15 (15% off) ready · free delivery over $45'
            : 'Ask Agent for dishes, combos & spice recommendations'}
        </p>
        <p className="text-[11px] text-white/85 flex items-center gap-1.5">
          <Check className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
          Prepared fresh at Mylapore Express kitchen
        </p>
      </div>

      {/* Items List */}
      {items.length === 0 ? (
        <div className="py-8 text-center space-y-2 border border-dashed border-purple-200 rounded-2xl bg-[#FAF6FE]/60">
          <ShoppingBag className="w-8 h-8 text-[#B5A8CC] mx-auto" />
          <p className="text-xs font-bold text-[#171321]">Your smart cart is empty</p>
          <p className="text-[11px] text-[#6E657E] px-4">
            Tell Agent what you are craving or click + Add on any dish.
          </p>
        </div>
      ) : (
        <div className="space-y-2.5 max-h-[260px] overflow-y-auto pr-1">
          {items.map((item: any) => (
            <div
              key={item.id}
              className="flex items-center gap-3 p-2.5 rounded-2xl bg-[#FAF6FE] border border-purple-100/80"
            >
              <img
                src={item.image || '/images/placeholder-dish.svg'}
                alt={item.name}
                onError={(e) => {
                  (e.target as HTMLImageElement).src = '/images/placeholder-dish.svg';
                }}
                className="w-12 h-12 rounded-xl object-cover shrink-0 bg-white"
              />
              <div className="flex-1 min-w-0">
                <p className="text-xs font-bold text-[#171321] truncate">{item.name}</p>
                <p className="text-[10px] text-[#6E657E] truncate">
                  {item.variantName || 'Regular'}
                  {item.spiceLevel ? ` · ${String(item.spiceLevel).replace(/_/g, ' ')}` : ''}
                </p>
                <p className="text-xs font-extrabold text-[#171321] mt-0.5">
                  ${Number(item.totalPrice).toFixed(2)}
                </p>
              </div>
              <div className="flex items-center gap-1 shrink-0">
                <button
                  type="button"
                  onClick={() => updateQuantity(item.id, item.quantity - 1)}
                  aria-label={`Decrease quantity of ${item.name}`}
                  className="w-7 h-7 rounded-full bg-white border border-purple-200 text-[#171321] flex items-center justify-center hover:bg-purple-50 cursor-pointer"
                >
                  {item.quantity <= 1 ? (
                    <Trash2 className="w-3 h-3 text-rose-600" />
                  ) : (
                    <Minus className="w-3 h-3" />
                  )}
                </button>
                <span className="text-xs font-bold w-5 text-center text-[#171321]">
                  {item.quantity}
                </span>
                <button
                  type="button"
                  onClick={() => updateQuantity(item.id, item.quantity + 1)}
                  aria-label={`Increase quantity of ${item.name}`}
                  className="w-7 h-7 rounded-full bg-[#171321] text-white flex items-center justify-center hover:bg-[#2B2340] cursor-pointer"
                >
                  <Plus className="w-3 h-3" />
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Goes Well With Upsell Card (Design 04 & 05) */}
      {pairingDish && (
        <div className="rounded-2xl border border-dashed border-purple-200 bg-[#FDF7FC] p-3 flex items-center justify-between gap-2">
          <div className="min-w-0">
            <p className="text-[10px] font-bold text-[#9353D3] flex items-center gap-1">
              <Sparkles className="w-3 h-3" /> Goes well with your order
            </p>
            <p className="text-xs font-bold text-[#171321] truncate mt-0.5">
              {pairingDish.name} · ${Number(pairingDish.basePrice).toFixed(2)}
            </p>
          </div>
          <button
            type="button"
            onClick={() => void handleAddPairing()}
            disabled={addingPairing}
            className="px-3 py-1.5 rounded-full bg-white hover:bg-purple-50 border border-purple-200 text-[11px] font-bold text-[#171321] shrink-0 cursor-pointer shadow-2xs active:scale-95"
          >
            + Add
          </button>
        </div>
      )}

      {/* Compact Coupon Form */}
      {items.length > 0 && (
        <form onSubmit={handleCouponSubmit} className="flex gap-1.5">
          <div className="flex-1 flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-[#FAF6FE] border border-purple-100">
            <Tag className="w-3 h-3 text-[#6E657E] shrink-0" />
            <input
              type="text"
              value={couponInput}
              onChange={(e) => setCouponInput(e.target.value)}
              placeholder="Promo code (MYLAPORE15)"
              className="flex-1 bg-transparent text-[11px] uppercase text-[#171321] placeholder:text-[#8E849F] focus:outline-none"
            />
          </div>
          <button
            type="submit"
            className="px-3 py-1.5 rounded-full bg-[#F2EBF9] hover:bg-purple-100 text-[#171321] text-[11px] font-bold cursor-pointer"
          >
            Apply
          </button>
        </form>
      )}

      {/* Breakdown */}
      {items.length > 0 && (
        <div className="space-y-1.5 text-xs text-[#6E657E] border-t border-purple-100 pt-3">
          <div className="flex justify-between">
            <span>Subtotal</span>
            <span className="font-semibold text-[#171321]">${subtotal.toFixed(2)}</span>
          </div>
          {discount > 0 && (
            <div className="flex justify-between text-emerald-700 font-semibold">
              <span className="flex items-center gap-1.5">
                Coupon {appliedCoupon}
                <button
                  type="button"
                  onClick={removeCoupon}
                  className="text-[10px] underline text-[#6E657E] hover:text-rose-600 cursor-pointer"
                >
                  Remove
                </button>
              </span>
              <span>-${discount.toFixed(2)}</span>
            </div>
          )}
          <div className="flex justify-between">
            <span>Delivery</span>
            <span className={isFreeDelivery ? 'text-emerald-700 font-semibold' : 'text-[#171321]'}>
              {isFreeDelivery ? 'Free' : `$${deliveryFee.toFixed(2)}`}
            </span>
          </div>
          <div className="flex justify-between">
            <span>Taxes (8.25%)</span>
            <span className="font-semibold text-[#171321]">${tax.toFixed(2)}</span>
          </div>
          <div className="flex justify-between items-center pt-2 border-t border-purple-100 text-sm font-extrabold text-[#171321]">
            <span>Total</span>
            <span className="text-lg">${total.toFixed(2)}</span>
          </div>

          {!user && (
            <p className="text-[10.5px] text-[#6E657E] flex items-center justify-center gap-1 pt-1">
              <Lock className="w-3 h-3 text-[#EA7B4D]" />
              Sign in required to place order · cart stays saved
            </p>
          )}

          {/* Full-width Place Order Pill CTA with glowing Amber total pill (Designs 04 & 05) */}
          <Link
            href="/checkout"
            className="mt-2 w-full flex items-center justify-between p-1.5 pl-5 rounded-full bg-[#171321] hover:bg-[#272038] text-white shadow-lg transition-all active:scale-[0.99]"
          >
            <span className="text-xs font-bold tracking-wide">
              {user ? 'Place order' : 'Sign In & Checkout'}
            </span>
            <span className="px-4 py-2 rounded-full mylapore-mic-btn text-white text-xs font-extrabold shadow-md">
              ${total.toFixed(2)}
            </span>
          </Link>
        </div>
      )}
    </aside>
  );
};

export default SmartCartSidebar;
