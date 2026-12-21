import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { SqliteDatabase } from '../../infrastructure/db/database.js';
import type { createAuthPreHandler } from '../auth/auth.middleware.js';
import { DomainError, type VentasService } from './ventas.service.js';
import type { SunatQueueService } from '../sunat/sunatQueue.service.js';
import { montoEnLetras } from '../../domain/taxCalculator.js';

const crearVentaSchema = z.object({
  tipoDocumento: z.enum(['01', '03']),
  serie: z.string().min(4).max(4).optional(),
  clienteId: z.string().optional(),
  items: z
    .array(
      z.object({
        productoId: z.string().min(1),
        cantidad: z.number().positive(),
        precioUnitarioConIgv: z.number().positive().optional(),
      })
    )
    .min(1),
  pagos: z
    .array(
      z.object({
        metodo: z.enum(['EFECTIVO', 'YAPE', 'PLIN', 'TARJETA', 'TRANSFERENCIA']),
        monto: z.number().positive(),
        referencia: z.string().max(80).optional(),
      })
    )
    .min(1),
  emitirEnLinea: z.boolean().optional(),
});

export function registerVentasRoutes(
  app: FastifyInstance,
  deps: {
    db: SqliteDatabase;
    ventasService: VentasService;
    sunatQueueService: SunatQueueService;
    offlineSignOnly: boolean;
    requireAuth: ReturnType<typeof createAuthPreHandler>;
  }
): void {
  app.post('/api/ventas', { preHandler: deps.requireAuth }, async (request, reply) => {
    const parsed = crearVentaSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ ok: false, error: parsed.error.flatten() });
    }

    try {
      // 1. Transaccion atomica local (venta + pagos + correlativo + comprobante PENDIENTE)
      const venta = deps.ventasService.crearVenta(request.tenant, parsed.data);

      // 2. Intento no bloqueante de firma local / envio segun modo (nunca revierte la venta)
      let estadoSunat = venta.estadoSunat;
      let hashCpe: string | null = null;
      let qrCadena = venta.qrCadena;
      let sunatDescripcion = 'Venta registrada en cola offline (PENDIENTE).';

      const soloFirmar = parsed.data.emitirEnLinea === true ? false : deps.offlineSignOnly;
      try {
        const sunatRes = await deps.sunatQueueService.procesarComprobante(
          request.tenant.empresaId,
          venta.comprobanteId,
          { soloFirmar }
        );
        estadoSunat = sunatRes.estadoSunat;
        hashCpe = sunatRes.hashCpe;
        if (sunatRes.qrCadena) qrCadena = sunatRes.qrCadena;
        sunatDescripcion = sunatRes.descripcion;
      } catch {
        // Si falla la comunicacion con Greenter, la venta sigue 100% valida y en cola PENDIENTE
      }

      return reply.code(201).send({
        ok: true,
        venta: {
          ...venta,
          estadoSunat,
          hashCpe,
          qrCadena,
          sunatDescripcion,
        },
      });
    } catch (err) {
      if (err instanceof DomainError) {
        return reply.code(err.statusCode).send({ ok: false, error: err.message });
      }
      throw err;
    }
  });

  app.get('/api/ventas', { preHandler: deps.requireAuth }, async (request) => {
    const { empresaId, sucursalId } = request.tenant;
    const items = deps.db.raw
      .prepare(
        `SELECT v.id, v.fecha_emision, v.total, v.vuelto_total, v.estado_venta,
                c.razon_social_nombre AS cliente_nombre,
                cp.id AS comprobante_id, cp.tipo_documento, cp.serie, cp.correlativo, cp.estado_sunat
         FROM ventas v
         JOIN clientes c ON c.id = v.cliente_id AND c.empresa_id = v.empresa_id
         JOIN comprobantes_sunat cp ON cp.venta_id = v.id AND cp.empresa_id = v.empresa_id
           AND cp.tipo_documento IN ('01', '03')
         WHERE v.empresa_id = ? AND v.sucursal_id = ?
         ORDER BY v.fecha_emision DESC LIMIT 50`
      )
      .all(empresaId, sucursalId);

    return { ok: true, items };
  });

  // Emitir Nota de Credito (07) por anulacion de venta
  app.post('/api/ventas/:id/nota-credito', { preHandler: deps.requireAuth }, async (request, reply) => {
    const { id } = request.params as { id: string };
    const body = (request.body as { codigoMotivo?: string; descripcionMotivo?: string }) ?? {};
    try {
      const nc = deps.ventasService.emitirNotaCredito(request.tenant, id, body);
      let estadoSunat = nc.estadoSunat;
      try {
        const sunatRes = await deps.sunatQueueService.procesarComprobante(
          request.tenant.empresaId,
          nc.comprobanteId,
          { soloFirmar: deps.offlineSignOnly }
        );
        estadoSunat = sunatRes.estadoSunat;
      } catch {
        // Queda en PENDIENTE en la cola offline
      }

      return reply.code(201).send({
        ok: true,
        notaCredito: {
          ...nc,
          estadoSunat,
        },
      });
    } catch (err) {
      if (err instanceof DomainError) {
        return reply.code(err.statusCode).send({ ok: false, error: err.message });
      }
      throw err;
    }
  });

  // Datos completos listos para imprimir Ticket 80mm / 58mm con QR SUNAT
  app.get('/api/ventas/:id/ticket', { preHandler: deps.requireAuth }, async (request, reply) => {
    const { id } = request.params as { id: string };
    const { empresaId } = request.tenant;

    const venta = deps.db.raw
      .prepare(
        `SELECT v.id, v.fecha_emision, v.moneda, v.op_gravadas, v.op_exoneradas, v.op_inafectas,
                v.igv, v.total, v.vuelto_total,
                e.ruc AS emp_ruc, e.razon_social AS emp_razon_social, e.nombre_comercial AS emp_nombre_comercial,
                e.direccion AS emp_direccion,
                c.tipo_doc AS cli_tipo_doc, c.num_doc AS cli_num_doc, c.razon_social_nombre AS cli_nombre,
                cp.tipo_documento, cp.serie, cp.correlativo, cp.estado_sunat, cp.hash_cpe, cp.qr_cadena
         FROM ventas v
         JOIN empresas e ON e.id = v.empresa_id
         JOIN clientes c ON c.id = v.cliente_id AND c.empresa_id = v.empresa_id
         JOIN comprobantes_sunat cp ON cp.venta_id = v.id AND cp.empresa_id = v.empresa_id
           AND cp.tipo_documento IN ('01', '03')
         WHERE v.id = ? AND v.empresa_id = ?`
      )
      .get(id, empresaId) as Record<string, unknown> | undefined;

    if (!venta) {
      return reply.code(404).send({ ok: false, error: 'Venta no encontrada.' });
    }

    const items = deps.db.raw
      .prepare(
        `SELECT codigo, descripcion, unidad_medida, cantidad, mto_precio_unitario, total_item, tipo_afectacion_igv
         FROM venta_detalles WHERE venta_id = ? AND empresa_id = ?`
      )
      .all(id, empresaId);

    const pagos = deps.db.raw
      .prepare('SELECT metodo, monto, referencia FROM venta_pagos WHERE venta_id = ? AND empresa_id = ?')
      .all(id, empresaId);

    return {
      ok: true,
      ticket: {
        ...venta,
        monto_letras: montoEnLetras(Number(venta.total), String(venta.moneda ?? 'PEN')),
        items,
        pagos,
      },
    };
  });
}
