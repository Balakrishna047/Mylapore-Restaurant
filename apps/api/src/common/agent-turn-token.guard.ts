import { CanActivate, ExecutionContext, Injectable, Logger, SetMetadata, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { PrismaService } from '../prisma/prisma.service';

/** Marks an /agent/* route that changes state (cancellation, support cases). */
export const REQUIRES_TURN_TOKEN = 'agent:requiresTurnToken';
export const RequiresTurnToken = () => SetMetadata(REQUIRES_TURN_TOKEN, true);

/** How long after a chat turn starts its token is accepted (turn deadline is 24s; Agentforce can be slower). */
export const TURN_TOKEN_TTL_MS = 120_000;

export type TurnTokenMode = 'optional' | 'writes' | 'required';

export function turnTokenMode(): TurnTokenMode {
  const v = (process.env.AGENT_TURN_TOKEN_MODE || 'optional').trim().toLowerCase();
  return v === 'required' || v === 'writes' ? v : 'optional';
}

/**
 * Verifies the per-turn capability the chat BFF sends to Agentforce as the `turn_token` variable, when
 * Salesforce forwards it back on /agent/* as the `x-turn-token` header. A valid token is one the BFF issued
 * for a chat turn that is still PROCESSING and started less than TURN_TOKEN_TTL_MS ago.
 *
 * Runs AFTER AgentforceApiKeyGuard. AGENT_TURN_TOKEN_MODE:
 *  - optional (default): a presented token must be valid; a missing token is allowed (Salesforce does not
 *    forward it yet, so enforcing would break the Concierge);
 *  - writes: additionally required on routes marked @RequiresTurnToken();
 *  - required: required on every /agent/* route.
 */
@Injectable()
export class AgentTurnTokenGuard implements CanActivate {
  private readonly logger = new Logger(AgentTurnTokenGuard.name);

  constructor(private readonly prisma: PrismaService, private readonly reflector: Reflector) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest();
    const raw = request.headers['x-turn-token'];
    const token = typeof raw === 'string' ? raw.trim() : '';
    const mode = turnTokenMode();
    const isWrite = this.reflector.getAllAndOverride<boolean>(REQUIRES_TURN_TOKEN, [context.getHandler(), context.getClass()]) === true;

    if (!token) {
      if (mode === 'required' || (mode === 'writes' && isWrite)) {
        throw new UnauthorizedException('This action must be called from an active chat turn (missing turn token).');
      }
      return true;
    }

    // Tokens are 64 hex chars (HMAC-SHA256); reject anything else without touching the database.
    if (!/^[a-f0-9]{64}$/i.test(token)) {
      throw new UnauthorizedException('Invalid turn token.');
    }

    const turn = await this.prisma.chatTurn.findFirst({
      where: {
        turnToken: token,
        status: 'PROCESSING',
        createdAt: { gte: new Date(Date.now() - TURN_TOKEN_TTL_MS) }
      },
      select: { id: true, sessionId: true }
    });
    if (!turn) {
      this.logger.warn('Rejected /agent/* call with an unknown, finished or expired turn token');
      throw new UnauthorizedException('Turn token is not valid for an active chat turn.');
    }

    request.agentTurn = { turnId: turn.id, sessionId: turn.sessionId };
    return true;
  }
}
