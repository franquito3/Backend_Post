import crypto from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { SqliteDatabase } from '../../infrastructure/db/database.js';
import type { createAuthPreHandler } from '../auth/auth.middleware.js';

const crearClienteSchema = z.object({
  tipoDoc: z.enum(['0', '1', '4', '6', '7']),
  numDoc: z.string().min(1).max(20),
  razonSocialNombre: z.string().min(2).max(200),
  direccion: z.string().max(250).optional().nullable(),
  email: z.string().email().optional().nullable(),
});

export function registerClientesRoutes(
  app: FastifyInstance,
  deps: { db: SqliteDatabase; requireAuth: ReturnType<typeof createAuthPreHandler> }
): void {
  app.get('/api/clientes', { preHandler: deps.requireAuth }, async (request) => {
    const q = ((request.query as { q?: string })?.q ?? '').trim();
    const { empresaId } = request.tenant;

    if (q !== '') {
      const like = `%${q}%`;
      const items = deps.db.raw
        .prepare(
          `SELECT id, tipo_doc, num_doc, razon_social_nombre, direccion, email
           FROM clientes
           WHERE empresa_id = ? AND (num_doc LIKE ? OR razon_social_nombre LIKE ?)
           ORDER BY razon_social_nombre ASC LIMIT 50`
        )
        .all(empresaId, like, like);
      return { ok: true, items };
    }

    const items = deps.db.raw
      .prepare(
        `SELECT id, tipo_doc, num_doc, razon_social_nombre, direccion, email
         FROM clientes WHERE empresa_id = ? ORDER BY razon_social_nombre ASC LIMIT 100`
      )
      .all(empresaId);
    return { ok: true, items };
  });

  app.post('/api/clientes', { preHandler: deps.requireAuth }, async (request, reply) => {
    const parsed = crearClienteSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ ok: false, error: parsed.error.flatten() });
    }

    const d = parsed.data;
    if (d.tipoDoc === '6' && d.numDoc.length !== 11) {
      return reply.code(400).send({ ok: false, error: 'El RUC debe tener exactamente 11 digitos.' });
    }
    if (d.tipoDoc === '1' && d.numDoc.length !== 8) {
      return reply.code(400).send({ ok: false, error: 'El DNI debe tener exactamente 8 digitos.' });
    }

    const id = `cli_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
    try {
      deps.db.raw
        .prepare(
          `INSERT INTO clientes (id, empresa_id, tipo_doc, num_doc, razon_social_nombre, direccion, email)
           VALUES (?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          id,
          request.tenant.empresaId,
          d.tipoDoc,
          d.numDoc,
          d.razonSocialNombre,
          d.direccion ?? null,
          d.email ?? null
        );
    } catch {
      return reply.code(409).send({ ok: false, error: 'Ya existe un cliente con ese tipo y numero de documento.' });
    }

    return reply.code(201).send({ ok: true, id });
  });
}
