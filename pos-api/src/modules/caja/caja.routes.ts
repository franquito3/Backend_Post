import crypto from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { SqliteDatabase } from '../../infrastructure/db/database.js';
import type { createAuthPreHandler } from '../auth/auth.middleware.js';
import { round2 } from '../../domain/taxCalculator.js';

const abrirCajaSchema = z.object({
  montoApertura: z.number().min(0).default(0),
});

const cerrarCajaSchema = z.object({
  montoCierreReal: z.number().min(0),
});

export function registerCajaRoutes(
  app: FastifyInstance,
  deps: { db: SqliteDatabase; requireAuth: ReturnType<typeof createAuthPreHandler> }
): void {
  app.get('/api/caja/actual', { preHandler: deps.requireAuth }, async (request) => {
    const { empresaId, sucursalId } = request.tenant;
    const caja = deps.db.raw
      .prepare(
        `SELECT id, monto_apertura, estado, abierta_en
         FROM cajas_turnos
         WHERE empresa_id = ? AND sucursal_id = ? AND estado = 'ABIERTA'
         ORDER BY abierta_en DESC LIMIT 1`
      )
      .get(empresaId, sucursalId);

    return { ok: true, caja: caja ?? null };
  });

  app.get('/api/caja/resumen', { preHandler: deps.requireAuth }, async (request) => {
    const { empresaId, sucursalId } = request.tenant;
    const caja = deps.db.raw
      .prepare(
        `SELECT id, monto_apertura, abierta_en FROM cajas_turnos
         WHERE empresa_id = ? AND sucursal_id = ? AND estado = 'ABIERTA'
         ORDER BY abierta_en DESC LIMIT 1`
      )
      .get(empresaId, sucursalId) as { id: string; monto_apertura: number; abierta_en: string } | undefined;

    if (!caja) {
      return { ok: true, cajaAbierta: false, resumen: null };
    }

    const porMetodo = deps.db.raw
      .prepare(
        `SELECT vp.metodo, COALESCE(SUM(vp.monto), 0) AS total
         FROM venta_pagos vp
         JOIN ventas v ON v.id = vp.venta_id AND v.empresa_id = vp.empresa_id
         WHERE v.caja_turno_id = ? AND v.empresa_id = ? AND v.estado_venta = 'COMPLETADA'
         GROUP BY vp.metodo`
      )
      .all(caja.id, empresaId);

    const totales = deps.db.raw
      .prepare(
        `SELECT
           COUNT(CASE WHEN estado_venta = 'COMPLETADA' THEN 1 END) AS cantidad_ventas,
           COUNT(CASE WHEN estado_venta = 'ANULADA' THEN 1 END) AS cantidad_anuladas,
           COALESCE(SUM(CASE WHEN estado_venta = 'COMPLETADA' THEN total ELSE 0 END), 0) AS total_vendido
         FROM ventas WHERE caja_turno_id = ? AND empresa_id = ?`
      )
      .get(caja.id, empresaId);

    return {
      ok: true,
      cajaAbierta: true,
      resumen: {
        cajaId: caja.id,
        montoApertura: caja.monto_apertura,
        abiertaEn: caja.abierta_en,
        totales,
        porMetodo,
      },
    };
  });

  app.post('/api/caja/abrir', { preHandler: deps.requireAuth }, async (request, reply) => {
    const parsed = abrirCajaSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({ ok: false, error: parsed.error.flatten() });
    }

    const { empresaId, sucursalId, usuarioId } = request.tenant;
    const abierta = deps.db.raw
      .prepare(
        `SELECT id FROM cajas_turnos
         WHERE empresa_id = ? AND sucursal_id = ? AND estado = 'ABIERTA' LIMIT 1`
      )
      .get(empresaId, sucursalId);

    if (abierta) {
      return reply.code(409).send({ ok: false, error: 'Ya existe una caja abierta en esta sucursal.' });
    }

    const id = `caj_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
    deps.db.raw
      .prepare(
        `INSERT INTO cajas_turnos (id, empresa_id, sucursal_id, usuario_id, monto_apertura, estado)
         VALUES (?, ?, ?, ?, ?, 'ABIERTA')`
      )
      .run(id, empresaId, sucursalId, usuarioId, round2(parsed.data.montoApertura));

    return reply.code(201).send({ ok: true, id, montoApertura: round2(parsed.data.montoApertura) });
  });

  app.post('/api/caja/cerrar', { preHandler: deps.requireAuth }, async (request, reply) => {
    const parsed = cerrarCajaSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ ok: false, error: parsed.error.flatten() });
    }

    const { empresaId, sucursalId } = request.tenant;
    const caja = deps.db.raw
      .prepare(
        `SELECT id, monto_apertura FROM cajas_turnos
         WHERE empresa_id = ? AND sucursal_id = ? AND estado = 'ABIERTA'
         ORDER BY abierta_en DESC LIMIT 1`
      )
      .get(empresaId, sucursalId) as { id: string; monto_apertura: number } | undefined;

    if (!caja) {
      return reply.code(404).send({ ok: false, error: 'No hay caja abierta para cerrar.' });
    }

    // Calcular ventas netas en efectivo (pagos en efectivo - vuelto) para arqueo
    const resumenEfectivo = deps.db.raw
      .prepare(
        `SELECT
           COALESCE(SUM(CASE WHEN vp.metodo = 'EFECTIVO' THEN vp.monto ELSE 0 END), 0) AS ingresos_efectivo,
           COALESCE((SELECT SUM(v2.vuelto_total) FROM ventas v2 WHERE v2.caja_turno_id = ? AND v2.empresa_id = ? AND v2.estado_venta = 'COMPLETADA'), 0) AS total_vueltos
         FROM ventas v
         JOIN venta_pagos vp ON vp.venta_id = v.id AND vp.empresa_id = v.empresa_id
         WHERE v.caja_turno_id = ? AND v.empresa_id = ? AND v.estado_venta = 'COMPLETADA'`
      )
      .get(caja.id, empresaId, caja.id, empresaId) as { ingresos_efectivo: number; total_vueltos: number };

    const montoEsperado = round2(
      caja.monto_apertura + resumenEfectivo.ingresos_efectivo - resumenEfectivo.total_vueltos
    );
    const montoReal = round2(parsed.data.montoCierreReal);

    deps.db.raw
      .prepare(
        `UPDATE cajas_turnos
         SET monto_cierre_esperado = ?, monto_cierre_real = ?, estado = 'CERRADA', cerrada_en = datetime('now')
         WHERE id = ? AND empresa_id = ?`
      )
      .run(montoEsperado, montoReal, caja.id, empresaId);

    return reply.send({
      ok: true,
      cajaId: caja.id,
      montoApertura: caja.monto_apertura,
      montoCierreEsperado: montoEsperado,
      montoCierreReal: montoReal,
      diferencia: round2(montoReal - montoEsperado),
    });
  });
}
