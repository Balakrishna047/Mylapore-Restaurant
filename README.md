# Mylapore Express: Enterprise Full-Stack Restaurant E-Commerce Platform

[![Node.js](https://img.shields.io/badge/Node.js-v20%2B-green.svg)](https://nodejs.org/)
[![NestJS](https://img.shields.io/badge/NestJS-v10-red.svg)](https://nestjs.com/)
[![Next.js](https://img.shields.io/badge/Next.js-v14.2-black.svg)](https://nextjs.org/)
[![PostgreSQL](https://img.shields.io/badge/PostgreSQL-16-blue.svg)](https://www.postgresql.org/)
[![Prisma](https://img.shields.io/badge/Prisma-v5.22-teal.svg)](https://www.prisma.io/)

An authentic South Indian culinary commerce and restaurant operations platform delivering blast-chilled, preservative-free traditional delicacies (Potato Kara Kari, Murungai Keerai Kootu, Puliyodarai, Vathal Kuzhambu, Bisi Bele Bath, stone-ground Idly Batter, Filter Coffee, etc.) with real-time order tracking, milestone-gated cancellation/refund policies, kitchen display systems (KDS), geolocation delivery zones, and customer support.

---

## 1. Repository Structure (Full-Stack Monorepo)

```
Mylapore/
├── apps/
│   ├── web/                           # Next.js 14 App Router Storefront (React, Tailwind CSS, Lucide)
│   └── api/                           # NestJS 10 Enterprise Commerce Engine (REST, JWT, Swagger)
│
├── packages/                          # Shared Monorepo Packages
│   ├── config/                        # Shared ESLint, Prettier, TypeScript configurations
│   ├── types/                         # Shared TypeScript interfaces & DTOs
│   └── validation/                    # Shared Zod validation schemas
│
├── specs/                             # Spec-Driven Development (SDD) Documentation
│   ├── 00-project-charter.md
│   ├── 01-business-requirements.md
│   ├── 02-functional-requirements.md
│   ├── 03-non-functional-requirements.md
│   ├── 04-system-architecture.md
│   ├── 05-frontend-specification.md
│   ├── 06-backend-specification.md
│   ├── 07-database-specification.md
│   ├── 08-api-contracts.md
│   ├── 09-security-specification.md
│   ├── 10-payment-specification.md
│   ├── 13-deployment-specification.md
│   ├── 14-testing-strategy.md
│   ├── 15-acceptance-criteria.md
│   ├── 16-risk-register.md
│   └── 17-implementation-roadmap.md
│
├── integrations/                      # Boundary Adapters & Documentation
│   ├── stripe/                        # Webhook signature verification & refund engine
│   └── salesforce/                    # Service Cloud & Agent Gateway boundary documentation
│
├── infrastructure/                    # Production Dockerfiles & Cloud manifests
├── render.yaml                        # Render Cloud Monorepo Deployment Blueprint
└── docker-compose.yml                 # Local PostgreSQL container
```

> **Note on Salesforce CRM**: The Salesforce Service Cloud metadata, custom objects, and Agentforce DX project are maintained in a dedicated companion repository (`Mylapore-Salesforce`).

---

## 2. Order State Machine & Policies

```
PENDING_PAYMENT ──> PAID ──> CONFIRMED ──> ACCEPTED ──> PREPARING ──> READY ──> OUT_FOR_DELIVERY ──> DELIVERED ──> COMPLETED
       │              │           │            │
       └──> CANCELLED <───────────┴────────────┘
```

- **Payment**: an order becomes `CONFIRMED` only when Stripe's signed `payment_intent.succeeded` webhook arrives (amount and currency are checked against the order). The browser never marks anything paid.
- **Rescheduling**: allowed while the order is `PENDING_PAYMENT`, `PAID`, `CONFIRMED` or `ACCEPTED` (no 2-hour rule is enforced in code).
- **Cancellation & Refunds** (percentages are the defaults of the `refund.percent.*` policy settings, editable by an admin):
  - up to `CONFIRMED`: 100% refund; `ACCEPTED`: 50%; `PREPARING` or later: cancellation refused.
  - A refund is only reported as done when Stripe accepted it. A refused/failed refund is recorded as `FAILED`, the order shows `paymentStatus = REFUND_PENDING`, and the periodic sweep retries it.
- **Kitchen Acceptance SLA**: orders still `CONFIRMED` after 15 minutes are auto-cancelled with a full refund (an in-process timer, checked every 60 seconds, safe to run on several instances because status changes are atomic).

---

## 3. Local Development Quickstart (Windows PowerShell)

```powershell
# 1. Install dependencies
pnpm install

# 2. Create the PostgreSQL schema (versioned migrations) and load DEVELOPMENT sample data
#    Needs DATABASE_URL in apps/api/.env. The dev seed deletes users/orders/coupons and refuses to run in production.
cd apps/api
npx prisma generate --schema=./prisma/schema.postgresql.prisma
npx prisma migrate deploy --schema=./prisma/schema.postgresql.prisma
pnpm build && node dist/prisma/seed.js
cd ../..

# 3. Start NestJS Backend API (Port 4000)
pnpm --filter @mylapore/api start:prod
# API: http://localhost:4000/api/v1
# Swagger: http://localhost:4000/api/docs

# 4. Start Next.js Frontend (Port 3000)
pnpm --filter @mylapore/web start
# Storefront: http://localhost:3000
```

---

## 4. Automated Test Suites

```powershell
pnpm --filter @mylapore/api test        # unit tests (jest) + API e2e tests (supertest), no database needed
pnpm --filter @mylapore/api test:unit   # unit only
pnpm --filter @mylapore/api test:e2e    # e2e only
```

- Unit tests exercise the real `OrdersService`, `PaymentsService`, `AgentService`, `ChatService` and the security guards.
- e2e tests boot the real `AppModule` against an in-memory database (`apps/api/test/support/fake-prisma.ts`) and cover order access, checkout -> Stripe webhook -> paid, refunds, `/agent/*` auth and ownership, the CORS allowlist, cart/chat isolation and admin guards. Stripe network calls are stubbed; webhook signatures are real. The in-memory database is not PostgreSQL: it does not prove migrations or SQL behaviour.
- Test environment variables for Salesforce/Stripe/database are blanked (`test/support/isolate-env.ts`) so tests can never reach a real service with credentials from your `.env`.
- Frontend Playwright specs exist under `apps/web` but are not part of this command and their current status has not been verified.

---

## 5. Render Cloud Production Deployment

This monorepo includes a complete `render.yaml` blueprint:
1. Connect this repository to your Render Dashboard.
2. Select **New > Blueprint** and select `render.yaml`.
3. Render provisions:
   - `mylapore-express-api`: NestJS Web Service on Port 10000 (`/api/v1/health`)
   - `mylapore-express-web`: Next.js 14 Web Service
   - `mylapore-express-db`: Managed PostgreSQL 16

### Live Production Endpoints:
- **Web Storefront:** [https://mylapore-express-web.onrender.com](https://mylapore-express-web.onrender.com)
- **REST API:** [https://mylapore-express-api.onrender.com/api/v1](https://mylapore-express-api.onrender.com/api/v1)
- **OpenAPI Swagger UI:** [https://mylapore-express-api.onrender.com/api/docs](https://mylapore-express-api.onrender.com/api/docs)
- **OpenAPI Schema for Salesforce External Services:** [https://mylapore-express-api.onrender.com/api/docs-json](https://mylapore-express-api.onrender.com/api/docs-json)

---

## 6. Configuration & Operations (what the code actually needs)

Required in production (the API fails closed when they are missing): `DATABASE_URL`, `JWT_SECRET`, `ORDER_ACCESS_SECRET` (or JWT_SECRET; guest order tokens expire after `ORDER_ACCESS_TTL_DAYS`, default 30), `CHAT_HMAC_SECRET`, `CORS_ORIGINS`, and `AGENTFORCE_API_KEY` / `X_GATEWAY_AUTH` (16+ chars) for `/agent/*`.

Payments: `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `STRIPE_PUBLISHABLE_KEY` (returned by `GET /payments/config` for Stripe Elements). With no Stripe key the app runs a clearly-labelled **demo checkout** (no money moves); in production that needs `PAYMENTS_DEMO_MODE=true`, otherwise checkout is refused. Point the Stripe webhook at `/api/v1/payments/stripe-webhook` and subscribe to `payment_intent.succeeded`, `payment_intent.payment_failed`, `payment_intent.canceled`, `refund.created`, `refund.updated`, `charge.refund.updated` and `charge.refunded`. A refund Stripe returns as `pending` stays `REFUND_PENDING` until `refund.updated` settles it; a refund Stripe later fails is marked `DECLINED` for staff and never resubmitted automatically.

Salesforce (optional): `SALESFORCE_ENABLED=true`, `SALESFORCE_INSTANCE_URL`, `SALESFORCE_CLIENT_ID`, `SALESFORCE_CLIENT_SECRET`, `SALESFORCE_AGENT_ID`, `SALESFORCE_WEBHOOK_SECRET`. Nothing talks to Salesforce unless `SALESFORCE_ENABLED` is exactly `true`. `AGENT_TURN_TOKEN_MODE` (`optional` default | `writes` | `required`) controls whether `/agent/*` demands the `x-turn-token` header carrying the chat turn's `turn_token`. A presented token is always checked; switch to `writes` only after the Salesforce actions forward it, or the Concierge's cancellation and support actions will be refused.

Database: schema changes ship as migrations in `apps/api/prisma/migrations` and are applied by `prisma migrate deploy` (never `db push`). A database originally created by `db push` must be baselined once: `pnpm --filter @mylapore/api prisma:migrate:baseline:pg`.

Menu & policies: production data is imported once with `pnpm db:import-menu -- --dry-run` then `--yes` (source: `apps/api/data/menu.catalog.json`), and afterwards managed through the admin API (`/admin/menu/*`, `/admin/policies/*`). Refund percentages, delivery, freshness, reheating and catering answers shown by chat come from the `PolicySetting` table; a missing value makes chat say it has no information instead of inventing one. An empty allergen list means **not reviewed**, never allergen-free.
