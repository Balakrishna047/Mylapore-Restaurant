import * as crypto from 'crypto';

/**
 * A guest cart token is a bearer capability: whoever holds it owns the cart. It must therefore be long and
 * unguessable, and must not be one of the server-reserved forms.
 */
export function isAcceptableGuestToken(token?: string | null): token is string {
  return (
    typeof token === 'string' &&
    /^[A-Za-z0-9_-]{32,128}$/.test(token) &&
    !token.startsWith('user_session_') &&
    token !== 'guest_default'
  );
}

export function newGuestToken(): string {
  return `guest_${crypto.randomUUID()}`;
}
