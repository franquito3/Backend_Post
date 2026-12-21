import Fastify, { type FastifyInstance } from 'fastify';
import cors from '@fastify/cors';
import type { AppEnv } from './config/env.js';
import { SqliteDatabase } from './infrastructure/db/database.js';
import { runMigrations } from './infrastructure/db/migrations.js';
import { SecretCipher } from './infrastructure/security/crypto.js';
import { TokenService } from './infrastructure/security/token.js';
import { HttpGreenterClient, type GreenterClient } from './infrastructure/sunat/greenterClient.js';
import { createAuthPreHandler } from './modules/auth/auth.middleware.js';
import { registerAuthRoutes } from './modules/auth/auth.routes.js';
import { registerProductosRoutes } from './modules/productos/productos.routes.js';
import { registerClientesRoutes } from './modules/clientes/clientes.routes.js';
import { registerCajaRoutes } from './modules/caja/caja.routes.js';
import { VentasService } from './modules/ventas/ventas.service.js';
import { registerVentasRoutes } from './modules/ventas/ventas.routes.js';
import { registerEmpresasRoutes } from './modules/empresas/empresas.routes.js';
import { SunatQueueService } from './modules/sunat/sunatQueue.service.js';
import { registerSunatRoutes } from './modules/sunat/sunat.routes.js';

export interface AppContext {
  app: FastifyInstance;
  db: SqliteDatabase;
  cipher: SecretCipher;
  sunatQueueService: SunatQueueService;
}

export async function buildApp(
  env: AppEnv,
  overrides?: { greenterClient?: GreenterClient; logger?: boolean }
): Promise<AppContext> {
  const app = Fastify({ logger: overrides?.logger ?? true });
  await app.register(cors, { origin: true });

  const db = new SqliteDatabase(env.DB_PATH);
  runMigrations(db);

  const cipher = new SecretCipher(env.ENCRYPTION_KEY);
  const tokenService = new TokenService(env.JWT_SECRET);
  const greenterClient =
    overrides?.greenterClient ??
    new HttpGreenterClient({
      baseUrl: env.GREENTER_URL,
      internalToken: env.GREENTER_INTERNAL_TOKEN,
      timeoutMs: env.GREENTER_TIMEOUT_MS,
    });

  const requireAuth = createAuthPreHandler(tokenService);
  const ventasService = new VentasService(db);
  const sunatQueueService = new SunatQueueService(db, cipher, greenterClient);

  app.get('/', async () => ({
    ok: true,
    service: 'pos-api',
    version: '1.0.0',
    mode: 'offline-first',
    health: '/health',
    endpoints: [
      'POST /api/auth/login',
      'GET /api/productos',
      'GET /api/clientes',
      'GET /api/caja/actual',
      'POST /api/caja/abrir',
      'POST /api/caja/cerrar',
      'POST /api/ventas',
      'GET /api/ventas/:id/ticket',
      'GET /api/sunat/comprobantes',
    ],
  }));

  app.get('/health', async () => ({
    ok: true,
    service: 'pos-api',
    mode: 'offline-first',
    sqlite: 'WAL',
  }));

  registerAuthRoutes(app, { db, tokenService, requireAuth });
  registerProductosRoutes(app, { db, requireAuth });
  registerClientesRoutes(app, { db, requireAuth });
  registerCajaRoutes(app, { db, requireAuth });
  registerVentasRoutes(app, {
    db,
    ventasService,
    sunatQueueService,
    offlineSignOnly: env.POS_OFFLINE_SIGN_ONLY,
    requireAuth,
  });
  registerEmpresasRoutes(app, { db, cipher, requireAuth });
  registerSunatRoutes(app, { db, sunatQueueService, requireAuth });

  app.addHook('onClose', async () => {
    db.close();
  });

  return { app, db, cipher, sunatQueueService };
}
