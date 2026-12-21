import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { SqliteDatabase } from '../../infrastructure/db/database.js';
import type { SecretCipher } from '../../infrastructure/security/crypto.js';
import type { createAuthPreHandler } from '../auth/auth.middleware.js';

const sunatConfigSchema = z.object({
  sunatEntorno: z.enum(['BETA', 'PRODUCCION']).optional(),
  solUsuario: z.string().min(1).optional(),
  solClave: z.string().min(1).optional(),
  certFormato: z.enum(['PEM', 'PFX', 'P12']).optional(),
  certContenidoBase64: z.string().min(16).optional(),
  certClave: z.string().nullable().optional(),
  leyendaAmazonia: z.boolean().optional(),
});

export function registerEmpresasRoutes(
  app: FastifyInstance,
  deps: {
    db: SqliteDatabase;
    cipher: SecretCipher;
    requireAuth: ReturnType<typeof createAuthPreHandler>;
  }
): void {
  app.get('/api/empresa/series', { preHandler: deps.requireAuth }, async (request) => {
    const { empresaId, sucursalId } = request.tenant;
    const series = deps.db.raw
      .prepare(
        `SELECT id, tipo_documento, serie, correlativo_actual, activo
         FROM series_comprobantes
         WHERE empresa_id = ? AND sucursal_id = ?
         ORDER BY tipo_documento ASC, serie ASC`
      )
      .all(empresaId, sucursalId);
    return { ok: true, series };
  });

  app.get('/api/empresa/sunat-config', { preHandler: deps.requireAuth }, async (request, reply) => {
    const row = deps.db.raw
      .prepare(
        `SELECT ruc, razon_social, nombre_comercial, sunat_entorno, sol_usuario,
                sol_clave_enc, cert_formato, cert_contenido_enc, leyenda_amazonia
         FROM empresas WHERE id = ?`
      )
      .get(request.tenant.empresaId) as
      | {
          ruc: string;
          razon_social: string;
          nombre_comercial: string;
          sunat_entorno: string;
          sol_usuario: string | null;
          sol_clave_enc: string | null;
          cert_formato: string | null;
          cert_contenido_enc: string | null;
          leyenda_amazonia: number;
        }
      | undefined;

    if (!row) {
      return reply.code(404).send({ ok: false, error: 'Empresa no encontrada.' });
    }

    return {
      ok: true,
      config: {
        ruc: row.ruc,
        razonSocial: row.razon_social,
        nombreComercial: row.nombre_comercial,
        sunatEntorno: row.sunat_entorno,
        solUsuario: row.sol_usuario ?? '',
        tieneSolClave: Boolean(row.sol_clave_enc),
        certFormato: row.cert_formato ?? 'PEM',
        tieneCertificado: Boolean(row.cert_contenido_enc),
        leyendaAmazonia: row.leyenda_amazonia === 1,
      },
    };
  });

  app.put('/api/empresa/sunat-config', { preHandler: deps.requireAuth }, async (request, reply) => {
    if (request.tenant.rol !== 'ADMIN') {
      return reply.code(403).send({ ok: false, error: 'Solo ADMIN puede modificar configuracion SUNAT.' });
    }

    const parsed = sunatConfigSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ ok: false, error: parsed.error.flatten() });
    }

    const d = parsed.data;
    const updates: string[] = [];
    const params: Array<string | number | null> = [];

    if (d.sunatEntorno !== undefined) {
      updates.push('sunat_entorno = ?');
      params.push(d.sunatEntorno);
    }
    if (d.solUsuario !== undefined) {
      updates.push('sol_usuario = ?');
      params.push(d.solUsuario);
    }
    if (d.solClave !== undefined) {
      updates.push('sol_clave_enc = ?');
      params.push(deps.cipher.encrypt(d.solClave));
    }
    if (d.certFormato !== undefined) {
      updates.push('cert_formato = ?');
      params.push(d.certFormato);
    }
    if (d.certContenidoBase64 !== undefined) {
      updates.push('cert_contenido_enc = ?');
      params.push(deps.cipher.encrypt(d.certContenidoBase64));
    }
    if (d.certClave !== undefined) {
      updates.push('cert_clave_enc = ?');
      params.push(d.certClave ? deps.cipher.encrypt(d.certClave) : null);
    }
    if (d.leyendaAmazonia !== undefined) {
      updates.push('leyenda_amazonia = ?');
      params.push(d.leyendaAmazonia ? 1 : 0);
    }

    if (updates.length === 0) {
      return reply.code(400).send({ ok: false, error: 'No se enviaron campos para actualizar.' });
    }

    params.push(request.tenant.empresaId);
    deps.db.raw.prepare(`UPDATE empresas SET ${updates.join(', ')} WHERE id = ?`).run(...params);

    return { ok: true, mensaje: 'Configuracion SUNAT actualizada y cifrada correctamente.' };
  });
}
