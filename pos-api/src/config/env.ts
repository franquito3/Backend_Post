import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';

function loadDotEnv(filePath: string): void {
  if (!fs.existsSync(filePath)) return;
  const content = fs.readFileSync(filePath, 'utf8');
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eqIndex = line.indexOf('=');
    if (eqIndex === -1) continue;
    const key = line.slice(0, eqIndex).trim();
    const val = line.slice(eqIndex + 1).trim().replace(/^["']|["']$/g, '');
    if (key && process.env[key] === undefined) {
      process.env[key] = val;
    }
  }
}

loadDotEnv(path.resolve(process.cwd(), '.env'));

const envSchema = z.object({
  PORT: z.coerce.number().int().positive().default(3000),
  HOST: z.string().default('127.0.0.1'),
  DB_PATH: z.string().default('./data/pos.sqlite'),
  JWT_SECRET: z.string().min(16).default('dev-jwt-secret-cambiar-en-produccion-32chars'),
  ENCRYPTION_KEY: z.string().min(16).default('dev-encryption-key-cambiar-en-produccion-32chars'),
  GREENTER_URL: z.string().url().default('http://127.0.0.1:8081'),
  GREENTER_INTERNAL_TOKEN: z.string().default('dev-internal-token-cambiar-en-produccion'),
  GREENTER_TIMEOUT_MS: z.coerce.number().int().positive().default(8000),
  SUNAT_WORKER_INTERVAL_MS: z.coerce.number().int().nonnegative().default(30000),
  POS_OFFLINE_SIGN_ONLY: z
    .string()
    .optional()
    .transform((v) => v === undefined || v.toLowerCase() === 'true' || v === '1'),
});

export type AppEnv = z.infer<typeof envSchema>;

export function loadEnv(overrides?: Partial<Record<keyof AppEnv, string>>): AppEnv {
  return envSchema.parse({ ...process.env, ...overrides });
}
