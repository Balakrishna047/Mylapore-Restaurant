/**
 * Safe wrapper around `prisma migrate deploy` for PostgreSQL production deploys.
 * Handles Error P3005 (legacy `db push` database lacking `_prisma_migrations`) by
 * inspecting live schema metadata and marking already-present migrations as applied
 * before running `prisma migrate deploy` for remaining migrations.
 */
const path = require('path');
const { spawnSync } = require('child_process');

const apiDir = path.resolve(__dirname, '..');
const schemaArg = './prisma/schema.postgresql.prisma';
const prismaCli = require.resolve('prisma/build/index.js', { paths: [apiDir] });

function runPrisma(args) {
  const res = spawnSync(process.execPath, [prismaCli, ...args], {
    cwd: apiDir,
    encoding: 'utf8'
  });
  if (res.stdout) process.stdout.write(res.stdout);
  if (res.stderr) process.stderr.write(res.stderr);
  return {
    status: res.status ?? 1,
    output: `${res.stdout || ''}\n${res.stderr || ''}`
  };
}

async function detectAlreadyAppliedMigrations() {
  if (!process.env.DATABASE_URL) {
    try {
      require(require.resolve('dotenv', { paths: [apiDir] })).config({
        path: path.join(apiDir, '.env')
      });
    } catch {
      /* ignore missing dotenv */
    }
  }

  const { PrismaClient } = require(require.resolve('@prisma/client', { paths: [apiDir] }));
  const prisma = new PrismaClient();
  try {
    const tables = await prisma.$queryRawUnsafe(`
      SELECT table_name
      FROM information_schema.tables
      WHERE table_schema = 'public'
    `);
    const tableSet = new Set(tables.map((r) => r.table_name));

    if (tableSet.has('_prisma_migrations') || !tableSet.has('MenuItem')) {
      return [];
    }

    const toResolve = ['0_init'];

    const cols = await prisma.$queryRawUnsafe(`
      SELECT table_name, column_name
      FROM information_schema.columns
      WHERE table_schema = 'public'
        AND table_name = 'ChatSession'
        AND column_name IN ('agentSessionId', 'lockedUntil', 'agentSequence', 'agentSessionStartedAt')
    `);
    if (tableSet.has('PolicySetting') && cols.length === 4) {
      toResolve.push('20261124000000_policy_chat_state');
    }

    const idxs = await prisma.$queryRawUnsafe(`
      SELECT indexname
      FROM pg_indexes
      WHERE schemaname = 'public'
        AND indexname = 'ChatTurn_turnToken_idx'
    `);
    if (idxs.length > 0) {
      toResolve.push('20261124010000_chat_turn_token_index');
    }

    return toResolve;
  } finally {
    await prisma.$disconnect();
  }
}

async function main() {
  const firstAttempt = runPrisma(['migrate', 'deploy', `--schema=${schemaArg}`]);
  if (firstAttempt.status === 0) {
    process.exit(0);
  }

  const isP3005 =
    firstAttempt.output.includes('P3005') ||
    firstAttempt.output.includes('database schema is not empty');
  if (!isP3005) {
    process.exit(firstAttempt.status);
  }

  console.log('[deploy-pg] Detected P3005 on un-baselined PostgreSQL schema; inspecting live tables...');
  const toResolve = await detectAlreadyAppliedMigrations();
  if (toResolve.length === 0) {
    console.error('[deploy-pg] Cannot safely determine baseline state; aborting.');
    process.exit(firstAttempt.status);
  }

  for (const migrationName of toResolve) {
    console.log(`[deploy-pg] Marking existing migration as applied: ${migrationName}`);
    const resolveRes = runPrisma(['migrate', 'resolve', '--applied', migrationName, `--schema=${schemaArg}`]);
    if (resolveRes.status !== 0) {
      process.exit(resolveRes.status);
    }
  }

  const retry = runPrisma(['migrate', 'deploy', `--schema=${schemaArg}`]);
  process.exit(retry.status);
}

main().catch((err) => {
  console.error('[deploy-pg] Unexpected error:', err);
  process.exit(1);
});
