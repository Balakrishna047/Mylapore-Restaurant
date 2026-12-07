import { Injectable, BadRequestException, UnauthorizedException, ConflictException, ServiceUnavailableException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import * as bcrypt from 'bcryptjs';
import { OAuth2Client } from 'google-auth-library';
import { PrismaService } from '../prisma/prisma.service';

@Injectable()
export class AuthService {
  constructor(
    private prisma: PrismaService,
    private jwtService: JwtService
  ) {}

  private getGoogleClientIds(): string[] {
    return (process.env.GOOGLE_CLIENT_ID || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
  }

  getProviders() {
    const ids = this.getGoogleClientIds();
    return {
      google: {
        enabled: ids.length > 0,
        clientId: ids[0] || null
      }
    };
  }

  async register(data: { email: string; password: string; name: string; phone?: string }) {
    const existing = await this.prisma.user.findUnique({
      where: { email: data.email.toLowerCase().trim() }
    });
    if (existing) {
      throw new ConflictException('An account with this email address already exists');
    }

    const passwordHash = await bcrypt.hash(data.password, 10);
    const user = await this.prisma.user.create({
      data: {
        email: data.email.toLowerCase().trim(),
        passwordHash,
        authProvider: 'LOCAL',
        name: data.name.trim(),
        phone: data.phone?.trim(),
        role: 'CUSTOMER'
      },
      select: {
        id: true,
        email: true,
        name: true,
        phone: true,
        role: true,
        avatarUrl: true,
        authProvider: true,
        createdAt: true
      }
    });

    const token = this.generateToken(user);
    return { user, token };
  }

  async login(data: { email: string; password: string }) {
    const user = await this.prisma.user.findUnique({
      where: { email: data.email.toLowerCase().trim() }
    });

    if (!user) {
      throw new UnauthorizedException('Invalid email or password');
    }
    if (!user.passwordHash) {
      throw new UnauthorizedException('This account uses Google Sign-In. Please continue with Google.');
    }

    const isMatch = await bcrypt.compare(data.password, user.passwordHash);
    if (!isMatch) {
      throw new UnauthorizedException('Invalid email or password');
    }

    const profile = {
      id: user.id,
      email: user.email,
      name: user.name,
      phone: user.phone,
      role: user.role,
      avatarUrl: user.avatarUrl,
      authProvider: user.authProvider,
      createdAt: user.createdAt
    };

    const token = this.generateToken(profile);
    return { user: profile, token };
  }

  async loginWithGoogle(credential: string, oauthClient?: OAuth2Client) {
    const clientIds = this.getGoogleClientIds();
    if (clientIds.length === 0) {
      throw new ServiceUnavailableException('Google Sign-In is not configured on the server (missing GOOGLE_CLIENT_ID).');
    }

    let payload: any;
    try {
      const client = oauthClient ?? new OAuth2Client();
      const ticket = await client.verifyIdToken({
        idToken: credential,
        audience: clientIds
      });
      payload = ticket.getPayload();
    } catch {
      throw new UnauthorizedException('Invalid or expired Google Sign-In credential');
    }

    if (!payload?.sub || !payload?.email || payload.email_verified !== true) {
      throw new UnauthorizedException('Google account must have a verified email address');
    }

    const email = String(payload.email).toLowerCase().trim();
    const googleId = String(payload.sub);
    const displayName = String(payload.name || email.split('@')[0]).trim();
    const picture = typeof payload.picture === 'string' && payload.picture ? payload.picture : null;

    const existing = await this.prisma.user.findFirst({
      where: {
        OR: [{ googleId }, { email }]
      }
    });

    const userSelect = {
      id: true,
      email: true,
      name: true,
      phone: true,
      role: true,
      avatarUrl: true,
      authProvider: true,
      createdAt: true
    };

    let user: any;
    if (existing) {
      if (existing.googleId && existing.googleId !== googleId) {
        throw new UnauthorizedException('This email is already linked to a different Google account.');
      }
      const nextProvider = existing.passwordHash ? 'HYBRID' : 'GOOGLE';
      user = await this.prisma.user.update({
        where: { id: existing.id },
        data: {
          googleId,
          authProvider: nextProvider,
          ...(picture ? { avatarUrl: picture } : {}),
          ...(!existing.name ? { name: displayName } : {})
        },
        select: userSelect
      });
    } else {
      user = await this.prisma.user.create({
        data: {
          email,
          googleId,
          avatarUrl: picture,
          authProvider: 'GOOGLE',
          passwordHash: null,
          name: displayName,
          role: 'CUSTOMER'
        },
        select: userSelect
      });
    }

    const token = this.generateToken(user);
    return { user, token };
  }

  async getProfile(userId: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        email: true,
        name: true,
        phone: true,
        role: true,
        avatarUrl: true,
        authProvider: true,
        createdAt: true,
        addresses: true
      }
    });
    if (!user) {
      throw new UnauthorizedException('User not found');
    }
    return user;
  }

  private generateToken(user: { id: string; email: string; role: string; name: string }) {
    const payload = { sub: user.id, email: user.email, role: user.role, name: user.name };
    return this.jwtService.sign(payload);
  }
}
