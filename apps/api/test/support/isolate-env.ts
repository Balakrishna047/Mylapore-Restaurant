/**
 * Jest setup: keep every test hermetic.
 * @prisma/client auto-loads apps/api/.env when imported (it never overrides variables that are already
 * defined). Defining the integration variables here, as empty strings, guarantees tests can never reach
 * Salesforce, Stripe or a real database with a developer's local credentials.
 */
for (const k of [
  'DATABASE_URL',
  'SALESFORCE_LOGIN_URL',
  'SALESFORCE_INSTANCE_URL',
  'SALESFORCE_AGENT_ID',
  'SALESFORCE_CLIENT_ID',
  'SALESFORCE_CLIENT_SECRET',
  'SALESFORCE_RUN_AS_USER',
  'SALESFORCE_PASSWORD',
  'SALESFORCE_USERNAME',
  'SALESFORCE_WEBHOOK_SECRET',
  'STRIPE_SECRET_KEY',
  'STRIPE_WEBHOOK_SECRET',
  'STRIPE_PUBLISHABLE_KEY',
  'AGENTFORCE_API_KEY',
  'X_GATEWAY_AUTH'
]) {
  process.env[k] = '';
}
process.env.SALESFORCE_ENABLED = 'false';
process.env.NODE_ENV = 'test';
