import {
  Injectable,
  CanActivate,
  ExecutionContext,
  HttpException,
  HttpStatus,
  NotFoundException
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';

const HTTP_STATUS_LOCKED = 423;
/** Longer than the 24s turn deadline, so a crashed instance can never hold a session forever. */
export const SESSION_LOCK_TTL_MS = 30_000;

/**
 * Per-session turn mutex stored in the database (ChatSession.lockedUntil), so it holds across
 * any number of server instances. Acquisition is a single atomic conditional UPDATE.
 * ChatService.executeTurn releases the lock in its `finally` block.
 */
@Injectable()
export class SessionLockGuard implements CanActivate {
  constructor(private prisma: PrismaService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest();
    const sessionToken = request.headers['x-chat-session-token'];

    if (!sessionToken || typeof sessionToken !== 'string') {
      throw new HttpException(
        { statusCode: HttpStatus.BAD_REQUEST, error: 'Bad Request', message: 'Missing required x-chat-session-token header' },
        HttpStatus.BAD_REQUEST
      );
    }

    const now = new Date();
    const claimed = await this.prisma.chatSession.updateMany({
      where: { sessionToken, OR: [{ lockedUntil: null }, { lockedUntil: { lt: now } }] },
      data: { lockedUntil: new Date(now.getTime() + SESSION_LOCK_TTL_MS) }
    });

    if (claimed.count === 1) return true;

    const exists = await this.prisma.chatSession.findUnique({ where: { sessionToken }, select: { id: true } });
    if (!exists) {
      throw new NotFoundException('Chat session not found. Please initialize a new session.');
    }
    throw new HttpException(
      { statusCode: HTTP_STATUS_LOCKED, error: 'Locked', message: 'A chat turn is already in progress for this session. Please wait.' },
      HTTP_STATUS_LOCKED
    );
  }

  static async release(prisma: PrismaService, sessionToken: string) {
    await prisma.chatSession.updateMany({ where: { sessionToken }, data: { lockedUntil: null } });
  }
}
