import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { SqliteDatabase } from '../../infrastructure/db/database.js';
import type { TokenService } from '../../infrastructure/security/token.js';
import { verifyPassword } from '../../infrastructure/security/password.js';
import type { RolUsuario } from '../../domain/types.js';

const loginSchema = z.object({
  ruc: z.string().min(11).max(11).optional(),
  email: z.string().email(),
  password: z.string().min(1),
});

export function registerAuthRoutes(
  app: FastifyInstance,
  deps: { db: SqliteDatabase; tokenService: TokenService; requireAuth: ReturnType<typeof import('./auth.middleware.js').createAuthPreHandler> }
): void {
  app.post('/api/auth/login', async (request, reply) => {
    const parsed = loginSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ ok: false, error: parsed.error.flatten() });
    }

    const { ruc, email, password } = parsed.data;
    const row = ruc
      ? (deps.db.raw
          .prepare(
            `SELECT u.id, u.empresa_id, u.sucursal_id, u.email, u.nombre, u.password_hash, u.rol,
                    e.ruc, e.razon_social, e.nombre_comercial
             FROM usuarios u
             JOIN empresas e ON e.id = u.empresa_id
             WHERE e.ruc = ? AND lower(u.email) = lower(?) AND u.activo = 1 AND e.activo = 1`
          )
          .get(ruc, email) as
          | {
              id: string;
              empresa_id: string;
              sucursal_id: string;
              email: string;
              nombre: string;
              password_hash: string;
              rol: RolUsuario;
              ruc: string;
              razon_social: string;
              nombre_comercial: string;
            }
          | undefined)
      : (deps.db.raw
          .prepare(
            `SELECT u.id, u.empresa_id, u.sucursal_id, u.email, u.nombre, u.password_hash, u.rol,
                    e.ruc, e.razon_social, e.nombre_comercial
             FROM usuarios u
             JOIN empresas e ON e.id = u.empresa_id
             WHERE lower(u.email) = lower(?) AND u.activo = 1 AND e.activo = 1
             LIMIT 1`
          )
          .get(email) as
          | {
              id: string;
              empresa_id: string;
              sucursal_id: string;
              email: string;
              nombre: string;
              password_hash: string;
              rol: RolUsuario;
              ruc: string;
              razon_social: string;
              nombre_comercial: string;
            }
          | undefined);

    if (!row || !verifyPassword(password, row.password_hash)) {
      return reply.code(401).send({ ok: false, error: 'Credenciales invalidas.' });
    }

    const token = deps.tokenService.sign({
      empresaId: row.empresa_id,
      sucursalId: row.sucursal_id,
      usuarioId: row.id,
      rol: row.rol,
    });

    return reply.send({
      ok: true,
      token,
      usuario: {
        id: row.id,
        nombre: row.nombre,
        email: row.email,
        rol: row.rol,
        empresaId: row.empresa_id,
        sucursalId: row.sucursal_id,
        ruc: row.ruc,
        razonSocial: row.razon_social,
        nombreComercial: row.nombre_comercial,
      },
    });
  });

  app.get('/api/auth/me', { preHandler: deps.requireAuth }, async (request) => {
    return { ok: true, tenant: request.tenant };
  });
}
