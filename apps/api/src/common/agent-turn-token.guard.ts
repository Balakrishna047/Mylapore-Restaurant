import { CanActivate, ExecutionContext, Injectable, Logger, SetMetadata, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import * as crypto from 'crypto';
import { PrismaService } from '../prisma/prisma.service';

/** Marks an /agent/* route that changes state (cancellation, support cases, cart, active orders). */
export const REQUIRES_TURN_TOKEN = 'agent:requiresTurnToken';
export const RequiresTurnToken = () => SetMetadata(REQUIRES_TURN_TOKEN, true);

/** How long after a chat turn starts its token is accepted (turn deadline is 24s; Agentforce can be slower). */
export const TURN_TOKEN_TTL_MS = 120_000;

export type TurnTokenMode = 'optional' | 'writes' | 'required';

export interface AgentTurnIdentity {
  turnId: string;
  sessionId: string;
  userId: string | null;
  customerEmail: string | null;
  customerName: string | null;
  cartToken: string | null;
}

export function turnTokenMode(): TurnTokenMode {
  const v = (process.env.AGENT_TURN_TOKEN_MODE || 'optional').trim().toLowerCase();
  return v === 'required' || v === 'writes' ? v : 'optional';
}

/**
 * Verifies the per-turn capability the chat BFF sends to Agentforce as the `turn_token` variable, when
 * Salesforce forwards it back on /agent/* as the `x-turn-token` header. A valid token is one the BFF issued
 * for a chat turn that is still PROCESSING and started less than TURN_TOKEN_TTL_MS ago.
 *
 * When a valid token is present, binds `request.agentTurn` to the owning ChatSession and authenticated User.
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

    const turn: any = await this.prisma.chatTurn.findFirst({
      where: {
        turnToken: token,
        status: 'PROCESSING',
        createdAt: { gte: new Date(Date.now() - TURN_TOKEN_TTL_MS) }
      },
      include: {
        session: {
          include: {
            user: {
              select: { id: true, email: true, name: true }
            }
          }
        }
      }
    });
    if (!turn) {
      this.logger.warn('Rejected /agent/* call with an unknown, finished or expired turn token');
      throw new UnauthorizedException('Turn token is not valid for an active chat turn.');
    }

    // Optional binding check: when caller presents sessionRef alongside CHAT_HMAC_SECRET, verify they match this session.
    const rawRef =
      (typeof request.headers['x-session-ref'] === 'string' && request.headers['x-session-ref'].trim()) ||
      (typeof request.body?.sessionRef === 'string' && request.body.sessionRef.trim()) ||
      (typeof request.query?.sessionRef === 'string' && request.query.sessionRef.trim()) ||
      '';
    if (rawRef && process.env.CHAT_HMAC_SECRET) {
      const expectedRef = `sref_${crypto
        .createHmac('sha256', process.env.CHAT_HMAC_SECRET)
        .update(`session:${turn.sessionId}`)
        .digest('hex')
        .slice(0, 32)}`;
      if (rawRef !== expectedRef) {
        this.logger.warn('Rejected /agent/* call with mismatched session_ref for turn token');
        throw new UnauthorizedException('Session reference mismatch for active turn token.');
      }
    }

    const session = turn.session || null;
    const user = session?.user || null;
    const identity: AgentTurnIdentity = {
      turnId: turn.id,
      sessionId: turn.sessionId,
      userId: session?.userId ?? user?.id ?? null,
      customerEmail: user?.email ?? null,
      customerName: user?.name ?? null,
      cartToken: session?.cartToken ?? null
    };
    request.agentTurn = identity;
    return true;
  }
}
