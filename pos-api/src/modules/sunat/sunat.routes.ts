import type { FastifyInstance } from 'fastify';
import type { SqliteDatabase } from '../../infrastructure/db/database.js';
import type { createAuthPreHandler } from '../auth/auth.middleware.js';
import type { SunatQueueService } from './sunatQueue.service.js';

export function registerSunatRoutes(
  app: FastifyInstance,
  deps: {
    db: SqliteDatabase;
    sunatQueueService: SunatQueueService;
    requireAuth: ReturnType<typeof createAuthPreHandler>;
  }
): void {
  app.get('/api/sunat/comprobantes', { preHandler: deps.requireAuth }, async (request) => {
    const estado = ((request.query as { estado?: string })?.estado ?? '').trim().toUpperCase();
    const { empresaId, sucursalId } = request.tenant;

    if (estado) {
      const items = deps.db.raw
        .prepare(
          `SELECT id, venta_id, tipo_documento, serie, correlativo, estado_sunat,
                  hash_cpe, sunat_codigo, sunat_descripcion, intentos, proximo_intento_en, actualizado_en
           FROM comprobantes_sunat
           WHERE empresa_id = ? AND sucursal_id = ? AND estado_sunat = ?
           ORDER BY actualizado_en DESC LIMIT 100`
        )
        .all(empresaId, sucursalId, estado);
      return { ok: true, items };
    }

    const items = deps.db.raw
      .prepare(
        `SELECT id, venta_id, tipo_documento, serie, correlativo, estado_sunat,
                hash_cpe, sunat_codigo, sunat_descripcion, intentos, proximo_intento_en, actualizado_en
         FROM comprobantes_sunat
         WHERE empresa_id = ? AND sucursal_id = ?
         ORDER BY actualizado_en DESC LIMIT 100`
      )
      .all(empresaId, sucursalId);

    return { ok: true, items };
  });

  app.post('/api/sunat/procesar-cola', { preHandler: deps.requireAuth }, async (request) => {
    const result = await deps.sunatQueueService.procesarColaPendiente(request.tenant.empresaId);
    return { ok: true, ...result };
  });

  app.post('/api/sunat/comprobantes/:id/reintentar', { preHandler: deps.requireAuth }, async (request, reply) => {
    const { id } = request.params as { id: string };
    try {
      const result = await deps.sunatQueueService.procesarComprobante(request.tenant.empresaId, id, {
        soloFirmar: false,
      });
      return { ok: true, ...result };
    } catch (err) {
      return reply.code(404).send({
        ok: false,
        error: err instanceof Error ? err.message : 'No se pudo reintentar el comprobante.',
      });
    }
  });
}
