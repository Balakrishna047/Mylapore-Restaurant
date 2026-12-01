import { INestApplication, ValidationPipe } from '@nestjs/common';
import helmet from 'helmet';
import { AllExceptionsFilter } from './common/http-exception.filter';
import { requestContext } from './common/request-context.middleware';

/** Comma-separated CORS_ORIGINS allowlist; defaults cover the deployed storefront and local dev. */
export function resolveAllowedOrigins(): string[] {
  return (process.env.CORS_ORIGINS || 'https://mylapore-express-web.onrender.com,http://localhost:3000')
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean);
}

/** Shared by main.ts and the e2e tests so tests exercise the real security configuration. */
export function configureApp(app: INestApplication) {
  app.use(requestContext);
  app.use(helmet({ crossOriginEmbedderPolicy: false, contentSecurityPolicy: false }));

  // Only allowlisted browser origins may make credentialed calls. Server-to-server callers
  // (Salesforce, Stripe) send no Origin header and are unaffected by CORS.
  const allowedOrigins = resolveAllowedOrigins();
  app.enableCors({
    origin: (origin: string | undefined, cb: (err: Error | null, allow?: boolean) => void) =>
      cb(null, !origin || allowedOrigins.includes(origin)),
    credentials: true,
    methods: 'GET,HEAD,PUT,PATCH,POST,DELETE,OPTIONS'
  });

  app.setGlobalPrefix('api/v1');
  app.useGlobalFilters(new AllExceptionsFilter());
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true, forbidNonWhitelisted: false }));
}
