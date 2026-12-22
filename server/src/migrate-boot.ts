import { spawnSync } from 'node:child_process';

const prismaBin = process.platform === 'win32' ? 'prisma.cmd' : 'prisma';

const result = spawnSync(prismaBin, ['migrate', 'deploy'], {
  stdio: 'inherit',
  shell: process.platform === 'win32',
  env: {
    ...process.env,
    // Neon PgBouncer poolers can time out on session advisory locks during deploys
    PRISMA_SCHEMA_DISABLE_ADVISORY_LOCK: process.env.PRISMA_SCHEMA_DISABLE_ADVISORY_LOCK || 'true',
  },
});

if (result.error) {
  console.error('Failed to execute prisma migrate deploy:', result.error);
  process.exit(1);
}

process.exit(result.status ?? 0);
