import crypto from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { SqliteDatabase } from '../../infrastructure/db/database.js';
import type { createAuthPreHandler } from '../auth/auth.middleware.js';

const crearProductoSchema = z.object({
  codigoInterno: z.string().min(1).max(40),
  codigoBarras: z.string().max(60).optional().nullable(),
  nombre: z.string().min(2).max(200),
  unidadMedida: z.string().min(1).max(10).default('NIU'),
  precioVentaUnit: z.number().positive(),
  tipoAfectacionIgv: z.enum(['10', '20', '30']).default('10'),
  stockActual: z.number().default(0),
});

export function registerProductosRoutes(
  app: FastifyInstance,
  deps: { db: SqliteDatabase; requireAuth: ReturnType<typeof createAuthPreHandler> }
): void {
  // Busqueda rapida para POS (por nombre, codigo interno o codigo de barras)
  app.get('/api/productos', { preHandler: deps.requireAuth }, async (request) => {
    const query = (request.query as { q?: string; barcode?: string }) ?? {};
    const { empresaId } = request.tenant;

    if (query.barcode) {
      const items = deps.db.raw
        .prepare(
          `SELECT id, codigo_interno, codigo_barras, nombre, unidad_medida,
                  precio_venta_unit, tipo_afectacion_igv, stock_actual
           FROM productos
           WHERE empresa_id = ? AND activo = 1 AND codigo_barras = ?
           LIMIT 10`
        )
        .all(empresaId, query.barcode.trim());
      return { ok: true, items };
    }

    if (query.q && query.q.trim() !== '') {
      const like = `%${query.q.trim()}%`;
      const items = deps.db.raw
        .prepare(
          `SELECT id, codigo_interno, codigo_barras, nombre, unidad_medida,
                  precio_venta_unit, tipo_afectacion_igv, stock_actual
           FROM productos
           WHERE empresa_id = ? AND activo = 1
             AND (nombre LIKE ? OR codigo_interno LIKE ? OR codigo_barras LIKE ?)
           ORDER BY nombre ASC LIMIT 50`
        )
        .all(empresaId, like, like, like);
      return { ok: true, items };
    }

    const items = deps.db.raw
      .prepare(
        `SELECT id, codigo_interno, codigo_barras, nombre, unidad_medida,
                precio_venta_unit, tipo_afectacion_igv, stock_actual
         FROM productos
         WHERE empresa_id = ? AND activo = 1
         ORDER BY nombre ASC LIMIT 100`
      )
      .all(empresaId);

    return { ok: true, items };
  });

  app.post('/api/productos', { preHandler: deps.requireAuth }, async (request, reply) => {
    const parsed = crearProductoSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ ok: false, error: parsed.error.flatten() });
    }

    const id = `prod_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
    const d = parsed.data;

    try {
      deps.db.raw
        .prepare(
          `INSERT INTO productos (
            id, empresa_id, codigo_interno, codigo_barras, nombre, unidad_medida,
            precio_venta_unit, tipo_afectacion_igv, stock_actual
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          id,
          request.tenant.empresaId,
          d.codigoInterno,
          d.codigoBarras ?? null,
          d.nombre,
          d.unidadMedida,
          d.precioVentaUnit,
          d.tipoAfectacionIgv,
          d.stockActual
        );
    } catch (err) {
      return reply.code(409).send({
        ok: false,
        error: err instanceof Error ? err.message : 'No se pudo crear el producto (codigo duplicado).',
      });
    }

    return reply.code(201).send({ ok: true, id });
  });
}
