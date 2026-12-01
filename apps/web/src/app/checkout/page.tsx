'use client';

import React, { useState, useEffect } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { api } from '@/lib/api';
import { saveOrderAccess } from '@/lib/orderAccess';
import { useCart } from '@/context/CartContext';
import { useAuth } from '@/context/AuthContext';
import { useLocation } from '@/context/LocationContext';
import { useToast } from '@/context/ToastContext';
import { Button } from '@/components/ui/Button';
import { CreditCard, Clock, MapPin, ArrowRight, Lock, AlertTriangle } from 'lucide-react';
import { loadStripe, type Stripe } from '@stripe/stripe-js';
import { Elements, PaymentElement, useElements, useStripe } from '@stripe/react-stripe-js';
import { CheckoutQuoteDto } from '@mylapore/shared-types';

interface PendingPayment {
  orderNumber: string;
  total: number;
  clientSecret: string | null;
  paymentIntentId: string | null;
  mode: 'STRIPE' | 'SIMULATED';
}

function StripePayForm({ orderNumber, total }: { orderNumber: string; total: number }) {
  const stripe = useStripe();
  const elements = useElements();
  const router = useRouter();
  const [paying, setPaying] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handlePay = async () => {
    if (!stripe || !elements || paying) return;
    setPaying(true);
    setError(null);
    const { error: stripeError } = await stripe.confirmPayment({
      elements,
      confirmParams: { return_url: `${window.location.origin}/orders/${orderNumber}` },
      redirect: 'if_required',
    });
    if (stripeError) {
      setError(stripeError.message || 'Your payment could not be completed. Please try again.');
      setPaying(false);
      return;
    }
    // Never marked paid here: the order page waits for the server (Stripe webhook) to confirm.
    router.push(`/orders/${orderNumber}`);
  };

  return (
    <div className="space-y-3">
      <PaymentElement />
      {error && (
        <p role="alert" className="text-xs text-destructive font-semibold">
          {error}
        </p>
      )}
      <Button
        type="button"
        onClick={handlePay}
        disabled={!stripe || !elements || paying}
        isLoading={paying}
        variant="primary"
        size="lg"
        className="w-full uppercase tracking-wider font-bold"
      >
        Pay ${total.toFixed(2)}
      </Button>
    </div>
  );
}

export default function CheckoutPage() {
  const router = useRouter();
  const { cart, refreshCart, appliedCoupon, applyCoupon, removeCoupon } = useCart();
  const { user } = useAuth();
  const { location, orderType: defaultOrderType } = useLocation();
  const toast = useToast();

  const [orderType, setOrderType] = useState<'DELIVERY' | 'PICKUP'>(defaultOrderType || 'DELIVERY');
  const [deliveryAddress, setDeliveryAddress] = useState(
    location?.address ||
      (user?.addresses?.[0]?.street
        ? `${user.addresses[0].street}, ${user.addresses[0].city}, ${user.addresses[0].state} ${user.addresses[0].zipCode}`
        : '1244 S Capitol Ave, San Jose, CA 95127')
  );
  const [deliverySlot, setDeliverySlot] = useState('Today, 6:00 PM - 7:00 PM');
  const [tip, setTip] = useState(3.0);
  const [couponCode, setCouponCode] = useState('');
  const [specialInstructions, setSpecialInstructions] = useState('');
  const [guestName, setGuestName] = useState(user?.name || '');
  const [guestEmail, setGuestEmail] = useState(user?.email || '');
  const [guestPhone, setGuestPhone] = useState(user?.phone || '');

  const [quote, setQuote] = useState<CheckoutQuoteDto | null>(null);
  const [loadingQuote, setLoadingQuote] = useState(true);
  const [isSubmitting, setIsSubmitting] = useState(false);

  // Payment configuration (from the API) and the order already created for this checkout.
  const [payMode, setPayMode] = useState<'STRIPE' | 'SIMULATED' | null>(null);
  const [stripePromise, setStripePromise] = useState<Promise<Stripe | null> | null>(null);
  const [pending, setPending] = useState<PendingPayment | null>(null);
  const locked = !!pending;

  useEffect(() => {
    let live = true;
    api
      .getPaymentConfig()
      .then((cfg) => {
        if (!live) return;
        const key = cfg.publishableKey || process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY || null;
        if (cfg.mode === 'STRIPE' && key) {
          setStripePromise(loadStripe(key));
          setPayMode('STRIPE');
        } else {
          setPayMode(cfg.mode === 'STRIPE' ? null : 'SIMULATED');
        }
      })
      .catch(() => {
        // Unknown mode: the server's create-intent response still decides; no demo banner is shown.
        if (live) setPayMode(null);
      });
    return () => {
      live = false;
    };
  }, []);

  // Client-side pricing calculation fallback to guarantee instant UI reactivity
  const cartSubtotal = cart?.subtotal || 0;
  const isFreeDelivery = cartSubtotal >= 45.0;
  const defaultDeliveryFee = isFreeDelivery ? 0 : 4.99;
  const fallbackDiscount =
    appliedCoupon === 'MYLAPORE15'
      ? Number((cartSubtotal * 0.15).toFixed(2))
      : appliedCoupon === 'WELCOME5'
      ? 5.0
      : 0;

  const displaySubtotal = quote?.subtotal !== undefined ? quote.subtotal : cartSubtotal;
  const displayDiscount = quote?.discount !== undefined ? quote.discount : fallbackDiscount;
  const displayDeliveryFee = quote?.deliveryFee !== undefined ? quote.deliveryFee : defaultDeliveryFee;
  const displayTax = quote?.tax !== undefined ? quote.tax : Number((Math.max(0, displaySubtotal - displayDiscount) * 0.0825).toFixed(2));
  const displayTotal = quote?.total !== undefined ? quote.total : Number((Math.max(0, displaySubtotal - displayDiscount) + displayTax + displayDeliveryFee + tip).toFixed(2));

  useEffect(() => {
    async function fetchQuote() {
      if (!cart || cart.items.length === 0) return;
      try {
        setLoadingQuote(true);
        const data = await api.getQuote({
          orderType,
          couponCode: appliedCoupon || undefined,
          tip,
          deliveryAddressText: deliveryAddress,
        });
        setQuote(data);
      } catch (err) {
        console.error('Failed to calculate server quote:', err);
      } finally {
        setLoadingQuote(false);
      }
    }
    fetchQuote();
  }, [cart, orderType, appliedCoupon, tip, deliveryAddress]);

  const handleApplyCoupon = (e: React.FormEvent) => {
    e.preventDefault();
    const code = couponCode.toUpperCase().trim();
    if (!code) return;
    const ok = applyCoupon(code);
    if (ok) {
      setCouponCode('');
      toast.success('Promo Code Applied', `Discount activated.`);
    } else {
      toast.error('Invalid Coupon Code', 'Try MYLAPORE15 (15% off) or WELCOME5 ($5 off).');
    }
  };

  const handlePlaceOrder = async (e: React.FormEvent) => {
    e.preventDefault();
    if (pending) return; // order already created: never create a second one
    if (!cart || cart.items.length === 0) {
      toast.warning('Empty Cart', 'Please add dishes to checkout.');
      return;
    }

    // Guests must give a real email: it is how they prove ownership of the order later.
    if (!user && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(guestEmail.trim())) {
      toast.warning('Email Required', 'Please enter the email address for your order confirmation.');
      return;
    }

    try {
      setIsSubmitting(true);
      const res = await api.createOrderIntent({
        orderType,
        deliveryAddressText:
          orderType === 'DELIVERY'
            ? deliveryAddress
            : 'Pickup at Mylapore Express Kitchen',
        deliverySlot,
        couponCode: appliedCoupon || undefined,
        tip,
        specialInstructions,
        guestName: user ? user.name : guestName.trim() || undefined,
        guestEmail: user ? user.email : guestEmail.trim(),
        guestPhone: user ? user.phone : guestPhone.trim() || undefined,
      });

      // Remember this browser's proof of ownership for the order page (guests included).
      if (res.accessToken) saveOrderAccess(res.order.orderNumber, { token: res.accessToken });

      const orderNumber = res.order.orderNumber;
      const total = Number(res.order.total ?? displayTotal);

      if (res.paymentMode === 'SIMULATED' && res.paymentIntent?.paymentIntentId) {
        // Demo store: no Stripe account is configured, so no card is charged.
        await api.confirmTestPayment(res.paymentIntent.paymentIntentId);
        toast.success('Demo Order Placed', `Order #${orderNumber} placed. No card was charged (demo mode).`);
        await refreshCart();
        router.push(`/orders/${orderNumber}`);
        return;
      }

      if (res.paymentMode === 'STRIPE' && res.paymentIntent?.clientSecret) {
        if (!stripePromise) {
          const cfg = await api.getPaymentConfig().catch(() => null);
          const key = cfg?.publishableKey || process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY;
          if (!key) throw new Error('Card payments are not available right now. Your order is saved as awaiting payment.');
          setStripePromise(loadStripe(key));
        }
        setPayMode('STRIPE');
        setPending({
          orderNumber,
          total,
          clientSecret: res.paymentIntent.clientSecret,
          paymentIntentId: res.paymentIntent.paymentIntentId,
          mode: 'STRIPE',
        });
        setIsSubmitting(false);
        toast.info('Order Created', `Order #${orderNumber} is awaiting payment. Enter your card details below.`);
        return;
      }

      throw new Error('Payment could not be started. Please try again.');
    } catch (err: any) {
      toast.error('Could not start payment', err.message || 'Please try again.');
      setIsSubmitting(false);
    }
  };

  if (!cart || cart.items.length === 0) {
    return (
      <div className="max-w-3xl mx-auto px-4 py-20 text-center">
        <h2 className="font-serif font-bold text-2xl text-foreground mb-3">Your cart is empty</h2>
        <p className="text-xs text-muted-foreground mb-6">
          Add dishes from our authentic South Indian menu to begin checkout.
        </p>
        <Link
          href="/"
          className="inline-flex items-center px-6 py-3 bg-primary text-primary-foreground text-xs font-bold rounded-full hover:bg-primary-hover shadow-xs"
        >
          Explore Menu
        </Link>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-background py-6 sm:py-8 w-full max-w-full overflow-x-hidden transition-colors duration-200">
      <div className="max-w-7xl 3xl:max-w-ultrawide mx-auto px-4 sm:px-6 lg:px-8">
        <h1 className="font-serif font-bold text-2xl sm:text-3xl text-foreground mb-8">
          Checkout
        </h1>

        <form onSubmit={handlePlaceOrder} className="grid grid-cols-1 lg:grid-cols-12 gap-8">
          {/* Left Form: Details, Fulfillment, Slot, Payment */}
          <div className="lg:col-span-7 space-y-6">
            {payMode === 'SIMULATED' && (
              <div role="alert" className="flex items-start gap-2 p-4 rounded-2xl border-2 border-warning bg-warning/10 text-warning text-xs font-bold">
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>DEMO MODE - no card is charged, no real payment. Do not enter card details.</span>
              </div>
            )}
            {locked && (
              <div className="p-4 rounded-2xl border border-border bg-surface-muted text-xs text-foreground">
                Order <strong>#{pending?.orderNumber}</strong> has been created and is awaiting payment. Details are locked
                so your payment matches your order. To change your order, manage it from{' '}
                <Link href={`/orders/${pending?.orderNumber}`} className="underline font-semibold">your order page</Link>.
              </div>
            )}
            <fieldset disabled={locked} className="space-y-6 min-w-0 border-0 p-0 m-0">
            {/* Fulfillment Mode Toggle */}
            <div className="bg-surface p-5 rounded-2xl border border-border shadow-2xs space-y-3">
              <h3 className="font-serif font-bold text-sm text-foreground uppercase tracking-wider">
                1. Fulfillment Mode
              </h3>
              <div className="grid grid-cols-2 gap-3">
                <button
                  type="button"
                  onClick={() => setOrderType('DELIVERY')}
                  className={`py-3 px-4 rounded-xl border text-xs font-bold flex items-center justify-center gap-2 transition-all cursor-pointer min-h-[44px] ${
                    orderType === 'DELIVERY'
                      ? 'border-primary bg-primary/10 text-primary ring-1 ring-primary'
                      : 'border-border text-foreground hover:border-accent'
                  }`}
                >
                  <MapPin className="w-4 h-4" />
                  <span>Doorstep Delivery</span>
                </button>
                <button
                  type="button"
                  onClick={() => setOrderType('PICKUP')}
                  className={`py-3 px-4 rounded-xl border text-xs font-bold flex items-center justify-center gap-2 transition-all cursor-pointer min-h-[44px] ${
                    orderType === 'PICKUP'
                      ? 'border-primary bg-primary/10 text-primary ring-1 ring-primary'
                      : 'border-border text-foreground hover:border-accent'
                  }`}
                >
                  <span>Kitchen Pickup ($0)</span>
                </button>
              </div>

              {orderType === 'DELIVERY' ? (
                <div className="pt-2">
                  <label className="block text-xs font-bold text-foreground mb-1">
                    Delivery Address
                  </label>
                  <input
                    type="text"
                    required
                    value={deliveryAddress}
                    onChange={(e) => setDeliveryAddress(e.target.value)}
                    placeholder="Street Address, City, State, Zip"
                    className="w-full px-3.5 py-2.5 text-xs bg-surface-muted text-foreground border border-border rounded-xl focus:outline-none focus:border-accent"
                  />
                </div>
              ) : (
                <p className="text-xs text-muted-foreground bg-surface-muted p-3 rounded-xl border border-border">
                  📍 Pickup at: <strong className="text-foreground">Mylapore Express Kitchen</strong>, San Jose / Bay Area Delivery Hub. We will notify you as soon as your order is blast-chilled and packaged.
                </p>
              )}
            </div>

            {/* Scheduled Time Slot */}
            <div className="bg-surface p-5 rounded-2xl border border-border shadow-2xs space-y-3">
              <h3 className="font-serif font-bold text-sm text-foreground uppercase tracking-wider flex items-center gap-2">
                <Clock className="w-4 h-4 text-accent" />
                <span>2. Scheduled Delivery Window</span>
              </h3>
              <p className="text-xs text-muted-foreground">
                Select your preferred blast-chilled delivery arrival window:
              </p>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                {[
                  'Today, 12:30 PM - 1:30 PM',
                  'Today, 6:00 PM - 7:00 PM',
                  'Tomorrow, 12:30 PM - 1:30 PM',
                  'Tomorrow, 6:00 PM - 7:00 PM',
                ].map((slot) => (
                  <button
                    key={slot}
                    type="button"
                    onClick={() => setDeliverySlot(slot)}
                    className={`p-3 rounded-xl border text-xs font-semibold text-left transition-all cursor-pointer min-h-[44px] ${
                      deliverySlot === slot
                        ? 'border-primary bg-primary/10 text-primary ring-1 ring-primary'
                        : 'border-border hover:border-accent text-foreground'
                    }`}
                  >
                    {slot}
                  </button>
                ))}
              </div>
            </div>

            {/* Contact Details */}
            {!user && (
              <div className="bg-surface p-5 rounded-2xl border border-border shadow-2xs space-y-3">
                <h3 className="font-serif font-bold text-sm text-foreground uppercase tracking-wider">
                  3. Customer Information
                </h3>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div>
                    <label className="block text-[11px] font-bold text-foreground mb-1">Your Name</label>
                    <input
                      type="text"
                      required
                      value={guestName}
                      onChange={(e) => setGuestName(e.target.value)}
                      placeholder="Anand Krishnan"
                      className="w-full px-3 py-2 text-xs bg-surface-muted text-foreground border border-border rounded-xl focus:outline-none focus:border-accent"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-bold text-foreground mb-1">Email</label>
                    <input
                      type="email"
                      required
                      value={guestEmail}
                      onChange={(e) => setGuestEmail(e.target.value)}
                      placeholder="customer@example.com"
                      className="w-full px-3 py-2 text-xs bg-surface-muted text-foreground border border-border rounded-xl focus:outline-none focus:border-accent"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-bold text-foreground mb-1">Phone</label>
                    <input
                      type="text"
                      required
                      value={guestPhone}
                      onChange={(e) => setGuestPhone(e.target.value)}
                      placeholder="Phone number"
                      className="w-full px-3 py-2 text-xs bg-surface-muted text-foreground border border-border rounded-xl focus:outline-none focus:border-accent"
                    />
                  </div>
                </div>
              </div>
            )}

            {/* Special Instructions */}
            <div className="bg-surface p-5 rounded-2xl border border-border shadow-2xs space-y-2">
              <label className="block text-xs font-bold text-foreground uppercase tracking-wider">
                Special Kitchen Instructions (Optional)
              </label>
              <textarea
                value={specialInstructions}
                onChange={(e) => setSpecialInstructions(e.target.value)}
                placeholder="Gate code, spice preference, or delivery drop-off notes..."
                rows={2}
                className="w-full px-3 py-2 text-xs bg-surface-muted text-foreground border border-border rounded-xl focus:outline-none focus:border-accent"
              />
            </div>

            </fieldset>

            {/* Payment */}
            <div className="bg-surface p-5 rounded-2xl border border-border shadow-2xs space-y-3">
              <h3 className="font-serif font-bold text-sm text-foreground uppercase tracking-wider flex items-center gap-2">
                <CreditCard className="w-4 h-4 text-primary" />
                <span>Payment</span>
              </h3>
              {pending?.mode === 'STRIPE' && pending.clientSecret && stripePromise ? (
                <Elements key={pending.clientSecret} stripe={stripePromise} options={{ clientSecret: pending.clientSecret }}>
                  <StripePayForm orderNumber={pending.orderNumber} total={pending.total} />
                </Elements>
              ) : payMode === 'SIMULATED' ? (
                <p className="text-xs text-muted-foreground">
                  Demo store: placing the order simulates a payment. No card is needed and none is charged.
                </p>
              ) : (
                <p className="text-xs text-muted-foreground flex items-center gap-1.5">
                  <Lock className="w-3 h-3" /> Continue to payment to securely enter your card details with Stripe.
                </p>
              )}
            </div>
          </div>

          {/* Right Column: Order Summary & Pay */}
          <div className="lg:col-span-5 space-y-6">
            <div className="bg-surface p-6 rounded-2xl border border-border shadow-md space-y-4 lg:sticky lg:top-28">
              <h3 className="font-serif font-bold text-base text-foreground pb-3 border-b border-border">
                Order Summary ({cart.itemCount} items)
              </h3>

              {/* Items List */}
              <div className="max-h-60 overflow-y-auto divide-y divide-border pr-1 space-y-2">
                {cart.items.map((item: any) => (
                  <div key={item.id} className="pt-2 flex justify-between items-center text-xs">
                    <div>
                      <p className="font-semibold text-foreground">{item.quantity}x {item.name}</p>
                      <span className="text-[10px] text-muted-foreground">{item.variantName || 'Regular'}</span>
                    </div>
                    <span className="font-bold text-primary">${item.totalPrice.toFixed(2)}</span>
                  </div>
                ))}
              </div>

              {/* Tip Selection */}
              <div className="border-t border-border pt-3 space-y-2">
                <label className="block text-xs font-bold text-foreground">Add Kitchen Tip</label>
                <div className="grid grid-cols-4 gap-2">
                  {[2.0, 3.0, 5.0, 0.0].map((t) => (
                    <button
                      key={t}
                      type="button"
                      disabled={locked}
                      onClick={() => setTip(t)}
                      className={`py-1.5 rounded-lg text-xs font-bold border transition-colors cursor-pointer min-h-[38px] ${
                        tip === t
                          ? 'border-primary bg-primary text-primary-foreground'
                          : 'border-border text-foreground hover:border-accent'
                      }`}
                    >
                      {t === 0 ? 'None' : `$${t.toFixed(2)}`}
                    </button>
                  ))}
                </div>
              </div>

              {/* Promo Code */}
              <div className="border-t border-border pt-3">
                <div className="flex gap-2">
                  <input
                    type="text"
                    placeholder="Coupon (MYLAPORE15)"
                    value={couponCode}
                    onChange={(e) => setCouponCode(e.target.value)}
                    disabled={locked}
                    className="flex-1 px-3 py-1.5 text-xs uppercase bg-surface-muted text-foreground border border-border rounded-lg focus:outline-none focus:border-accent"
                  />
                  <Button
                    type="button"
                    disabled={locked}
                    onClick={handleApplyCoupon}
                    variant="secondary"
                    size="sm"
                    className="font-bold"
                  >
                    Apply
                  </Button>
                </div>
                {appliedCoupon && (
                  <div className="flex items-center justify-between mt-1.5 text-[11px] text-success font-semibold">
                    <span>✓ Promo "{appliedCoupon}" active</span>
                    <button
                      type="button"
                      disabled={locked}
                      onClick={removeCoupon}
                      className="text-[10px] text-muted-foreground hover:text-destructive underline cursor-pointer font-normal"
                    >
                      Remove
                    </button>
                  </div>
                )}
              </div>

              {/* Pricing Breakdown */}
              <div className="border-t border-border pt-3 space-y-1.5 text-xs text-muted-foreground">
                <div className="flex justify-between">
                  <span>Subtotal</span>
                  <span className="text-foreground">${displaySubtotal.toFixed(2)}</span>
                </div>
                {displayDiscount > 0 ? (
                  <div className="flex justify-between text-success font-semibold">
                    <span>Discount {appliedCoupon ? `(${appliedCoupon})` : ''}</span>
                    <span>-${displayDiscount.toFixed(2)}</span>
                  </div>
                ) : null}
                <div className="flex justify-between">
                  <span>Sales Tax (8.25%)</span>
                  <span className="text-foreground">${displayTax.toFixed(2)}</span>
                </div>
                <div className="flex justify-between">
                  <span>Delivery Fee</span>
                  <span className="text-foreground">{displayDeliveryFee === 0 ? 'FREE' : `$${displayDeliveryFee.toFixed(2)}`}</span>
                </div>
                <div className="flex justify-between">
                  <span>Kitchen Tip</span>
                  <span className="text-foreground">${tip.toFixed(2)}</span>
                </div>
                <div className="flex justify-between font-serif font-bold text-base text-foreground pt-2 border-t border-border">
                  <span>Total Amount</span>
                  <span className="text-primary">${displayTotal.toFixed(2)}</span>
                </div>
              </div>

              {/* Submit Pay Button */}
              {!locked && (
                <Button
                  type="submit"
                  disabled={isSubmitting || loadingQuote}
                  isLoading={isSubmitting}
                  variant="primary"
                  size="lg"
                  className="w-full uppercase tracking-wider font-bold"
                  rightIcon={<ArrowRight className="w-4 h-4" />}
                >
                  {payMode === 'SIMULATED' ? `Place Demo Order ($${displayTotal.toFixed(2)})` : 'Continue to payment'}
                </Button>
              )}

              <div className="text-[10px] text-muted-foreground text-center pt-2">
                By placing this order you agree to our Terms of Service & Cancellation Policies.
              </div>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}
