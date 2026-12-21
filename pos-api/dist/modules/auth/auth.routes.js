import { z } from 'zod';
import { verifyPassword } from '../../infrastructure/security/password.js';
const loginSchema = z.object({
    ruc: z.string().min(11).max(11).optional(),
    email: z.string().email(),
    password: z.string().min(1),
});
export function registerAuthRoutes(app, deps) {
    app.post('/api/auth/login', async (request, reply) => {
        const parsed = loginSchema.safeParse(request.body);
        if (!parsed.success) {
            return reply.code(400).send({ ok: false, error: parsed.error.flatten() });
        }
        const { ruc, email, password } = parsed.data;
        const row = ruc
            ? deps.db.raw
                .prepare(`SELECT u.id, u.empresa_id, u.sucursal_id, u.email, u.nombre, u.password_hash, u.rol,
                    e.ruc, e.razon_social, e.nombre_comercial
             FROM usuarios u
             JOIN empresas e ON e.id = u.empresa_id
             WHERE e.ruc = ? AND lower(u.email) = lower(?) AND u.activo = 1 AND e.activo = 1`)
                .get(ruc, email)
            : deps.db.raw
                .prepare(`SELECT u.id, u.empresa_id, u.sucursal_id, u.email, u.nombre, u.password_hash, u.rol,
                    e.ruc, e.razon_social, e.nombre_comercial
             FROM usuarios u
             JOIN empresas e ON e.id = u.empresa_id
             WHERE lower(u.email) = lower(?) AND u.activo = 1 AND e.activo = 1
             LIMIT 1`)
                .get(email);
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
