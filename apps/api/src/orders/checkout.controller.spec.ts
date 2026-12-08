import { ForbiddenException, BadRequestException, UnauthorizedException } from '@nestjs/common';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { CheckoutController } from './checkout.controller';
import { PaymentsController } from '../payments/payments.controller';
import { JwtAuthGuard } from '../common/jwt-auth.guard';

describe('Checkout & Payment auth enforcement', () => {
  it('protects CheckoutController at class level with JwtAuthGuard (rejecting anonymous callers)', () => {
    const guards = Reflect.getMetadata(GUARDS_METADATA, CheckoutController);
    expect(guards).toContain(JwtAuthGuard);
  });

  it('rejects unauthenticated quote and createIntent calls with UnauthorizedException and forwards only verified userId', async () => {
    const ordersService = {
      quoteCheckout: jest.fn().mockResolvedValue({ subtotal: 25, total: 27.06 }),
      createOrder: jest.fn().mockResolvedValue({ order: { orderNumber: 'MYL-2026-1099' } })
    };
    const ctrl = new CheckoutController(ordersService as any);

    await expect(ctrl.getQuote({ orderType: 'DELIVERY' }, undefined)).rejects.toThrow(UnauthorizedException);
    await expect(
      ctrl.createIntent({ orderType: 'DELIVERY', deliverySlot: 'Today, 6:00 PM - 7:00 PM' }, undefined)
    ).rejects.toThrow(UnauthorizedException);

    await ctrl.getQuote({ orderType: 'PICKUP', tip: 2 }, 'user-123');
    expect(ordersService.quoteCheckout).toHaveBeenCalledWith({
      userId: 'user-123',
      orderType: 'PICKUP',
      couponCode: undefined,
      tip: 2
    });

    await ctrl.createIntent(
      { orderType: 'PICKUP', deliverySlot: 'Today, 6:00 PM - 7:00 PM', guestEmail: 'ignored@anon.test' },
      'user-123'
    );
    expect(ordersService.createOrder).toHaveBeenCalledWith(
      expect.objectContaining({ userId: 'user-123', orderType: 'PICKUP' })
    );
    expect((ordersService.createOrder.mock.calls[0][0] as any).sessionToken).toBeUndefined();
  });

  it('protects PaymentsController.testConfirm with JwtAuthGuard while preserving simulated mode checks', async () => {
    const guards = Reflect.getMetadata(GUARDS_METADATA, PaymentsController.prototype.testConfirm);
    expect(guards).toContain(JwtAuthGuard);

    const ctrl = new PaymentsController(
      { confirmOrderPayment: jest.fn() } as any,
      { isSimulated: () => false } as any
    );
    await expect(ctrl.testConfirm('pi_sim_1_2')).rejects.toThrow(ForbiddenException);
  });

  it('JwtAuthGuard throws UnauthorizedException when authentication token is missing or invalid', () => {
    const guard = new JwtAuthGuard();
    expect(() => guard.handleRequest(null, null, null)).toThrow(UnauthorizedException);
    expect(() => guard.handleRequest(new BadRequestException('bad'), null, null)).toThrow(BadRequestException);
    expect(guard.handleRequest(null, { id: 'user-1' }, null)).toEqual({ id: 'user-1' });
  });
});
