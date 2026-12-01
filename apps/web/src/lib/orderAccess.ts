/**
 * Per-tab proof that this browser may view/manage a guest order.
 * - accessToken: issued by the API at checkout (or after a successful email lookup)
 * - email: the checkout email a guest typed on the Track Order form
 * Kept in sessionStorage (never in the URL) and sent as headers. Storage can be unavailable
 * (private mode, blocked storage); callers then simply fall back to sign-in or email lookup.
 */
export interface OrderAccess {
  token?: string;
  email?: string;
}

const key = (orderRef: string) => `mylapore-order-access:${orderRef.trim().toUpperCase()}`;

export function getOrderAccess(orderRef: string): OrderAccess {
  try {
    const raw = window.sessionStorage.getItem(key(orderRef));
    return raw ? (JSON.parse(raw) as OrderAccess) : {};
  } catch {
    return {};
  }
}

export function saveOrderAccess(orderRef: string, access: OrderAccess): void {
  try {
    const merged = { ...getOrderAccess(orderRef), ...access };
    window.sessionStorage.setItem(key(orderRef), JSON.stringify(merged));
  } catch {
    // Storage unavailable: the order page will ask the guest to look the order up again.
  }
}

export function orderAccessHeaders(access?: OrderAccess): Record<string, string> {
  const headers: Record<string, string> = {};
  if (access?.token) headers['x-order-access-token'] = access.token;
  if (access?.email) headers['x-order-email'] = access.email;
  return headers;
}
