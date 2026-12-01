import { CanActivate, ExecutionContext, Injectable, Logger, UnauthorizedException } from '@nestjs/common';
import * as crypto from 'crypto';

/**
 * Authenticates Salesforce Agentforce callouts to /agent/*.
 * Keys come ONLY from AGENTFORCE_API_KEY / X_GATEWAY_AUTH (at least 16 characters).
 * There are no built-in defaults: if neither is configured, every request is rejected (fail closed).
 */
@Injectable()
export class AgentforceApiKeyGuard implements CanActivate {
  private readonly logger = new Logger(AgentforceApiKeyGuard.name);

  private static safeEqual(a: string, b: string): boolean {
    const ab = Buffer.from(a);
    const bb = Buffer.from(b);
    return ab.length === bb.length && crypto.timingSafeEqual(ab, bb);
  }

  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest();
    const presented =
      request.headers['x-agentforce-api-key'] ||
      request.headers['x-gateway-auth'] ||
      (request.headers['authorization']?.startsWith('Bearer ')
        ? request.headers['authorization'].slice(7)
        : null);

    const accepted = [process.env.AGENTFORCE_API_KEY, process.env.X_GATEWAY_AUTH].filter(
      (k): k is string => typeof k === 'string' && k.length >= 16
    );

    if (accepted.length === 0) {
      this.logger.error('AGENTFORCE_API_KEY / X_GATEWAY_AUTH not configured; rejecting /agent/* request');
      throw new UnauthorizedException('Agent gateway authentication is not configured.');
    }

    if (!presented || !accepted.some((k) => AgentforceApiKeyGuard.safeEqual(String(presented), k))) {
      throw new UnauthorizedException(
        'Unauthorized: Invalid or missing x-agentforce-api-key or x-gateway-auth header for Agentforce External Service.'
      );
    }

    request.agentforceVerified = true;
    return true;
  }
}
