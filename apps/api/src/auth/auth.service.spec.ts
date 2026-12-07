import { UnauthorizedException, ServiceUnavailableException } from '@nestjs/common';
import { AuthService } from './auth.service';

describe('AuthService (Google & Local Auth)', () => {
  let prismaMock: any;
  let jwtMock: any;
  let authService: AuthService;
  const origClientId = process.env.GOOGLE_CLIENT_ID;

  beforeEach(() => {
    prismaMock = {
      user: {
        findUnique: jest.fn(),
        findFirst: jest.fn(),
        create: jest.fn(),
        update: jest.fn()
      }
    };
    jwtMock = {
      sign: jest.fn().mockReturnValue('signed-jwt-token')
    };
    authService = new AuthService(prismaMock, jwtMock);
    delete process.env.GOOGLE_CLIENT_ID;
  });

  afterEach(() => {
    if (origClientId === undefined) delete process.env.GOOGLE_CLIENT_ID;
    else process.env.GOOGLE_CLIENT_ID = origClientId;
  });

  it('reports Google provider status dynamically from GOOGLE_CLIENT_ID env var', () => {
    expect(authService.getProviders()).toEqual({
      google: { enabled: false, clientId: null }
    });

    process.env.GOOGLE_CLIENT_ID = 'client-123.apps.googleusercontent.com';
    expect(authService.getProviders()).toEqual({
      google: { enabled: true, clientId: 'client-123.apps.googleusercontent.com' }
    });
  });

  it('throws ServiceUnavailableException if GOOGLE_CLIENT_ID is not configured', async () => {
    await expect(authService.loginWithGoogle('some.jwt.token')).rejects.toThrow(
      ServiceUnavailableException
    );
  });

  it('rejects local password login gracefully for Google-only accounts', async () => {
    prismaMock.user.findUnique.mockResolvedValue({
      id: 'u-google-1',
      email: 'priya@gmail.com',
      passwordHash: null,
      authProvider: 'GOOGLE',
      role: 'CUSTOMER'
    });

    await expect(
      authService.login({ email: 'priya@gmail.com', password: 'Password123!' })
    ).rejects.toThrow('This account uses Google Sign-In');
  });

  it('rejects unverified Google email tokens', async () => {
    process.env.GOOGLE_CLIENT_ID = 'client-123.apps.googleusercontent.com';
    const fakeOAuthClient: any = {
      verifyIdToken: jest.fn().mockResolvedValue({
        getPayload: () => ({
          sub: 'g-sub-1',
          email: 'unverified@gmail.com',
          email_verified: false
        })
      })
    };

    await expect(authService.loginWithGoogle('id.token.value', fakeOAuthClient)).rejects.toThrow(
      UnauthorizedException
    );
  });

  it('creates a new CUSTOMER account on first verified Google Sign-In', async () => {
    process.env.GOOGLE_CLIENT_ID = 'client-123.apps.googleusercontent.com';
    const fakeOAuthClient: any = {
      verifyIdToken: jest.fn().mockResolvedValue({
        getPayload: () => ({
          sub: 'g-sub-new',
          email: 'Bala.Guest@gmail.com',
          email_verified: true,
          name: 'Bala Guest',
          picture: 'https://lh3.googleusercontent.com/avatar.png'
        })
      })
    };

    prismaMock.user.findFirst.mockResolvedValue(null);
    prismaMock.user.create.mockImplementation(async ({ data }) => ({
      id: 'u-new-1',
      ...data,
      phone: null,
      createdAt: new Date()
    }));

    const result = await authService.loginWithGoogle('valid.google.jwt', fakeOAuthClient);

    expect(fakeOAuthClient.verifyIdToken).toHaveBeenCalledWith({
      idToken: 'valid.google.jwt',
      audience: ['client-123.apps.googleusercontent.com']
    });
    expect(prismaMock.user.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          email: 'bala.guest@gmail.com',
          googleId: 'g-sub-new',
          authProvider: 'GOOGLE',
          passwordHash: null,
          role: 'CUSTOMER'
        })
      })
    );
    expect(result.token).toBe('signed-jwt-token');
    expect(result.user.email).toBe('bala.guest@gmail.com');
  });

  it('links an existing local user as HYBRID and preserves role when verified email matches', async () => {
    process.env.GOOGLE_CLIENT_ID = 'client-123.apps.googleusercontent.com';
    const fakeOAuthClient: any = {
      verifyIdToken: jest.fn().mockResolvedValue({
        getPayload: () => ({
          sub: 'g-sub-link',
          email: 'admin@mylapore.com',
          email_verified: true,
          name: 'Admin User',
          picture: 'https://lh3.googleusercontent.com/admin.png'
        })
      })
    };

    prismaMock.user.findFirst.mockResolvedValue({
      id: 'u-admin-1',
      email: 'admin@mylapore.com',
      passwordHash: '$2a$10$hashedpw',
      googleId: null,
      role: 'RESTAURANT_ADMIN',
      name: 'Admin User'
    });
    prismaMock.user.update.mockImplementation(async ({ data }) => ({
      id: 'u-admin-1',
      email: 'admin@mylapore.com',
      role: 'RESTAURANT_ADMIN',
      name: 'Admin User',
      phone: null,
      ...data,
      createdAt: new Date()
    }));

    const result = await authService.loginWithGoogle('valid.google.jwt', fakeOAuthClient);

    expect(prismaMock.user.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'u-admin-1' },
        data: expect.objectContaining({
          googleId: 'g-sub-link',
          authProvider: 'HYBRID'
        })
      })
    );
    expect(result.user.role).toBe('RESTAURANT_ADMIN');
    expect(result.token).toBe('signed-jwt-token');
  });

  it('rejects sign-in when email is already linked to a different Google subject', async () => {
    process.env.GOOGLE_CLIENT_ID = 'client-123.apps.googleusercontent.com';
    const fakeOAuthClient: any = {
      verifyIdToken: jest.fn().mockResolvedValue({
        getPayload: () => ({
          sub: 'g-sub-attacker',
          email: 'priya@gmail.com',
          email_verified: true
        })
      })
    };

    prismaMock.user.findFirst.mockResolvedValue({
      id: 'u-1',
      email: 'priya@gmail.com',
      googleId: 'g-sub-original',
      passwordHash: null
    });

    await expect(authService.loginWithGoogle('valid.google.jwt', fakeOAuthClient)).rejects.toThrow(
      UnauthorizedException
    );
  });
});
