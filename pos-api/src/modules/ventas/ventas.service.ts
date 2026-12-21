import crypto from 'node:crypto';
import type { SqliteDatabase } from '../../infrastructure/db/database.js';
import {
  buildQrOfflinePreview,
  calcularTotalesVenta,
  montoEnLetras,
  round2,
  type ItemCalculoInput,
} from '../../domain/taxCalculator.js';
import type {
  EstadoSunat,
  MetodoPago,
  TenantContext,
  TipoAfectacionIgv,
  TipoDocumentoSunat,
} from '../../domain/types.js';

export interface CrearVentaInput {
  tipoDocumento: '01' | '03';
  serie?: string;
  clienteId?: string;
  items: Array<{
    productoId: string;
    cantidad: number;
    precioUnitarioConIgv?: number;
  }>;
  pagos: Array<{
    metodo: MetodoPago;
    monto: number;
    referencia?: string;
  }>;
}

export interface VentaCreadaResult {
  ventaId: string;
  comprobanteId: string;
  tipoDocumento: TipoDocumentoSunat;
  serie: string;
  correlativo: string;
  nombreArchivo: string;
  estadoSunat: EstadoSunat;
  opGravadas: number;
  opExoneradas: number;
  opInafectas: number;
  igv: number;
  total: number;
  vueltoTotal: number;
  montoLetras: string;
  qrCadena: string;
}

export class DomainError extends Error {
  constructor(
    message: string,
    public readonly statusCode = 400
  ) {
    super(message);
    this.name = 'DomainError';
  }
}

export class VentasService {
  constructor(private readonly db: SqliteDatabase) {}

  /**
   * Registra la venta, descuenta stock, guarda pagos mixtos y asigna correlativo de forma
   * 100% ATOMICA con BEGIN IMMEDIATE. Separa completamente la venta de la respuesta de SUNAT.
   */
  public crearVenta(tenant: TenantContext, input: CrearVentaInput): VentaCreadaResult {
    return this.db.withImmediateTransaction(() => {
      // 1. Verificar caja abierta en la sucursal del tenant
      const caja = this.db.raw
        .prepare(
          `SELECT id FROM cajas_turnos
           WHERE empresa_id = ? AND sucursal_id = ? AND estado = 'ABIERTA'
           ORDER BY abierta_en DESC LIMIT 1`
        )
        .get(tenant.empresaId, tenant.sucursalId) as { id: string } | undefined;

      if (!caja) {
        throw new DomainError('Debe abrir un turno de caja antes de registrar ventas.', 409);
      }

      // 2. Obtener RUC de la empresa (multi-tenant)
      const empresa = this.db.raw
        .prepare('SELECT ruc FROM empresas WHERE id = ? AND activo = 1')
        .get(tenant.empresaId) as { ruc: string } | undefined;
      if (!empresa) {
        throw new DomainError('Empresa no encontrada o inactiva.', 404);
      }

      // 3. Resolver cliente (para Boleta puede usar CLIENTES VARIOS si no se envia clienteId)
      const cliente = input.clienteId
        ? (this.db.raw
            .prepare(
              `SELECT id, tipo_doc, num_doc, razon_social_nombre
               FROM clientes WHERE id = ? AND empresa_id = ?`
            )
            .get(input.clienteId, tenant.empresaId) as
            | { id: string; tipo_doc: string; num_doc: string; razon_social_nombre: string }
            | undefined)
        : (this.db.raw
            .prepare(
              `SELECT id, tipo_doc, num_doc, razon_social_nombre
               FROM clientes WHERE empresa_id = ? AND tipo_doc = '0' AND num_doc = '00000000' LIMIT 1`
            )
            .get(tenant.empresaId) as
            | { id: string; tipo_doc: string; num_doc: string; razon_social_nombre: string }
            | undefined);

      if (!cliente) {
        throw new DomainError('Cliente no encontrado para esta empresa.', 404);
      }

      if (input.tipoDocumento === '01' && cliente.tipo_doc !== '6') {
        throw new DomainError('Para emitir Factura (01) el cliente debe tener RUC (tipo_doc = 6).', 400);
      }

      // 4. Cargar productos y calcular totales tributarios (IGV 10 / 20 / 30)
      const getProducto = this.db.raw.prepare(
        `SELECT id, codigo_interno, nombre, unidad_medida, precio_venta_unit, tipo_afectacion_igv
         FROM productos WHERE id = ? AND empresa_id = ? AND activo = 1`
      );

      const calcInputs: ItemCalculoInput[] = input.items.map((item) => {
        const prod = getProducto.get(item.productoId, tenant.empresaId) as
          | {
              id: string;
              codigo_interno: string;
              nombre: string;
              unidad_medida: string;
              precio_venta_unit: number;
              tipo_afectacion_igv: TipoAfectacionIgv;
            }
          | undefined;

        if (!prod) {
          throw new DomainError(`Producto no encontrado: ${item.productoId}`, 404);
        }

        return {
          productoId: prod.id,
          codigo: prod.codigo_interno,
          descripcion: prod.nombre,
          unidadMedida: prod.unidad_medida,
          cantidad: item.cantidad,
          precioUnitarioConIgv: item.precioUnitarioConIgv ?? prod.precio_venta_unit,
          tipoAfectacionIgv: prod.tipo_afectacion_igv,
        };
      });

      const totales = calcularTotalesVenta(calcInputs);

      // Regla SUNAT: Boleta >= S/ 700 exige identificar al cliente (no puede ser CLIENTES VARIOS)
      if (input.tipoDocumento === '03' && totales.total >= 700 && cliente.tipo_doc === '0') {
        throw new DomainError(
          'Boletas de S/ 700.00 o mas requieren identificar al cliente con DNI/RUC/CE.',
          400
        );
      }

      // 5. Validar pagos mixtos y calcular vuelto
      const sumaPagos = round2(input.pagos.reduce((acc, p) => acc + p.monto, 0));
      if (sumaPagos < totales.total) {
        throw new DomainError(
          `El monto pagado (S/ ${sumaPagos.toFixed(2)}) es menor al total (S/ ${totales.total.toFixed(2)}).`,
          400
        );
      }
      const vueltoTotal = round2(sumaPagos - totales.total);

      // 6. Correlativo ATOMICO (ya estamos dentro de BEGIN IMMEDIATE)
      const serieRow = input.serie
        ? (this.db.raw
            .prepare(
              `SELECT id, serie, correlativo_actual FROM series_comprobantes
               WHERE empresa_id = ? AND sucursal_id = ? AND tipo_documento = ? AND serie = ? AND activo = 1`
            )
            .get(tenant.empresaId, tenant.sucursalId, input.tipoDocumento, input.serie) as
            | { id: string; serie: string; correlativo_actual: number }
            | undefined)
        : (this.db.raw
            .prepare(
              `SELECT id, serie, correlativo_actual FROM series_comprobantes
               WHERE empresa_id = ? AND sucursal_id = ? AND tipo_documento = ? AND activo = 1
               ORDER BY serie ASC LIMIT 1`
            )
            .get(tenant.empresaId, tenant.sucursalId, input.tipoDocumento) as
            | { id: string; serie: string; correlativo_actual: number }
            | undefined);

      if (!serieRow) {
        throw new DomainError(
          `No existe serie activa para tipo_documento ${input.tipoDocumento} en esta sucursal.`,
          409
        );
      }

      const nuevoCorrelativoNum = serieRow.correlativo_actual + 1;
      const correlativoStr = String(nuevoCorrelativoNum).padStart(8, '0');

      this.db.raw
        .prepare('UPDATE series_comprobantes SET correlativo_actual = ? WHERE id = ? AND empresa_id = ?')
        .run(nuevoCorrelativoNum, serieRow.id, tenant.empresaId);

      // 7. Persistir venta, detalles, stock, pagos y comprobante en estado PENDIENTE
      const ventaId = `vta_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
      const comprobanteId = `cpe_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
      const fechaEmision = new Date().toISOString();
      const nombreArchivo = `${empresa.ruc}-${input.tipoDocumento}-${serieRow.serie}-${correlativoStr}`;

      this.db.raw
        .prepare(
          `INSERT INTO ventas (
            id, empresa_id, sucursal_id, caja_turno_id, usuario_id, cliente_id,
            fecha_emision, moneda, op_gravadas, op_exoneradas, op_inafectas,
            igv, total, vuelto_total, estado_venta
          ) VALUES (?, ?, ?, ?, ?, ?, ?, 'PEN', ?, ?, ?, ?, ?, ?, 'COMPLETADA')`
        )
        .run(
          ventaId,
          tenant.empresaId,
          tenant.sucursalId,
          caja.id,
          tenant.usuarioId,
          cliente.id,
          fechaEmision,
          totales.opGravadas,
          totales.opExoneradas,
          totales.opInafectas,
          totales.igv,
          totales.total,
          vueltoTotal
        );

      const insertDetalle = this.db.raw.prepare(
        `INSERT INTO venta_detalles (
          id, empresa_id, venta_id, producto_id, codigo, descripcion, unidad_medida,
          cantidad, tipo_afectacion_igv, porcentaje_igv, mto_valor_unitario,
          mto_valor_venta, mto_base_igv, igv_item, mto_precio_unitario, total_item
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      );
      const updateStock = this.db.raw.prepare(
        `UPDATE productos SET stock_actual = stock_actual - ?
         WHERE id = ? AND empresa_id = ?`
      );

      for (const item of totales.items) {
        insertDetalle.run(
          `det_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`,
          tenant.empresaId,
          ventaId,
          item.productoId,
          item.codigo,
          item.descripcion,
          item.unidadMedida,
          item.cantidad,
          item.tipoAfectacionIgv,
          item.porcentajeIgv,
          item.mtoValorUnitario,
          item.mtoValorVenta,
          item.mtoBaseIgv,
          item.igvItem,
          item.mtoPrecioUnitario,
          item.totalItem
        );

        if (item.productoId) {
          updateStock.run(item.cantidad, item.productoId, tenant.empresaId);
        }
      }

      const insertPago = this.db.raw.prepare(
        `INSERT INTO venta_pagos (id, empresa_id, venta_id, metodo, monto, referencia)
         VALUES (?, ?, ?, ?, ?, ?)`
      );
      for (const pago of input.pagos) {
        insertPago.run(
          `pag_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`,
          tenant.empresaId,
          ventaId,
          pago.metodo,
          round2(pago.monto),
          pago.referencia ?? null
        );
      }

      const qrPreview = buildQrOfflinePreview({
        ruc: empresa.ruc,
        tipoDoc: input.tipoDocumento,
        serie: serieRow.serie,
        correlativo: correlativoStr,
        igv: totales.igv,
        total: totales.total,
        fechaIso: fechaEmision,
        clienteTipoDoc: cliente.tipo_doc,
        clienteNumDoc: cliente.num_doc,
        hashCpe: '',
      });

      this.db.raw
        .prepare(
          `INSERT INTO comprobantes_sunat (
            id, empresa_id, sucursal_id, venta_id, tipo_documento, serie, correlativo,
            estado_sunat, nombre_archivo, qr_cadena, proximo_intento_en
          ) VALUES (?, ?, ?, ?, ?, ?, ?, 'PENDIENTE', ?, ?, datetime('now'))`
        )
        .run(
          comprobanteId,
          tenant.empresaId,
          tenant.sucursalId,
          ventaId,
          input.tipoDocumento,
          serieRow.serie,
          correlativoStr,
          nombreArchivo,
          qrPreview
        );

      return {
        ventaId,
        comprobanteId,
        tipoDocumento: input.tipoDocumento,
        serie: serieRow.serie,
        correlativo: correlativoStr,
        nombreArchivo,
        estadoSunat: 'PENDIENTE',
        opGravadas: totales.opGravadas,
        opExoneradas: totales.opExoneradas,
        opInafectas: totales.opInafectas,
        igv: totales.igv,
        total: totales.total,
        vueltoTotal,
        montoLetras: montoEnLetras(totales.total, 'PEN'),
        qrCadena: qrPreview,
      };
    });
  }

  /**
   * Emite una Nota de Credito (07) por anulacion total de una venta, repone stock
   * y asigna correlativo atomico (FC01 para Facturas, BC01 para Boletas).
   */
  public emitirNotaCredito(
    tenant: TenantContext,
    ventaId: string,
    input: { codigoMotivo?: string; descripcionMotivo?: string }
  ): {
    comprobanteId: string;
    ventaId: string;
    tipoDocumento: '07';
    serie: string;
    correlativo: string;
    nombreArchivo: string;
    docAfectadoNumero: string;
    estadoSunat: EstadoSunat;
  } {
    return this.db.withImmediateTransaction(() => {
      const venta = this.db.raw
        .prepare(
          `SELECT v.id, v.estado_venta, v.igv, v.total, v.fecha_emision,
                  e.ruc, c.tipo_doc AS cli_tipo_doc, c.num_doc AS cli_num_doc,
                  cp.tipo_documento AS orig_tipo, cp.serie AS orig_serie, cp.correlativo AS orig_correlativo
           FROM ventas v
           JOIN empresas e ON e.id = v.empresa_id
           JOIN clientes c ON c.id = v.cliente_id AND c.empresa_id = v.empresa_id
           JOIN comprobantes_sunat cp ON cp.venta_id = v.id AND cp.empresa_id = v.empresa_id
             AND cp.tipo_documento IN ('01', '03')
           WHERE v.id = ? AND v.empresa_id = ? AND v.sucursal_id = ?`
        )
        .get(ventaId, tenant.empresaId, tenant.sucursalId) as
        | {
            id: string;
            estado_venta: string;
            igv: number;
            total: number;
            fecha_emision: string;
            ruc: string;
            cli_tipo_doc: string;
            cli_num_doc: string;
            orig_tipo: '01' | '03';
            orig_serie: string;
            orig_correlativo: string;
          }
        | undefined;

      if (!venta) {
        throw new DomainError('Venta no encontrada para esta sucursal.', 404);
      }

      if (venta.estado_venta === 'ANULADA') {
        throw new DomainError('La venta ya fue anulada previamente.', 409);
      }

      // Serie de Nota de Credito segun documento afectado: FC* para 01, BC* para 03
      const prefijoSerie = venta.orig_tipo === '01' ? 'FC%' : 'BC%';
      const serieRow = this.db.raw
        .prepare(
          `SELECT id, serie, correlativo_actual FROM series_comprobantes
           WHERE empresa_id = ? AND sucursal_id = ? AND tipo_documento = '07'
             AND serie LIKE ? AND activo = 1
           ORDER BY serie ASC LIMIT 1`
        )
        .get(tenant.empresaId, tenant.sucursalId, prefijoSerie) as
        | { id: string; serie: string; correlativo_actual: number }
        | undefined;

      if (!serieRow) {
        throw new DomainError(`No hay serie activa de Nota de Credito (${prefijoSerie}) en esta sucursal.`, 409);
      }

      const nuevoCorrelativoNum = serieRow.correlativo_actual + 1;
      const correlativoStr = String(nuevoCorrelativoNum).padStart(8, '0');

      this.db.raw
        .prepare('UPDATE series_comprobantes SET correlativo_actual = ? WHERE id = ? AND empresa_id = ?')
        .run(nuevoCorrelativoNum, serieRow.id, tenant.empresaId);

      // Reponer stock de los productos vendidos
      const detalles = this.db.raw
        .prepare('SELECT producto_id, cantidad FROM venta_detalles WHERE venta_id = ? AND empresa_id = ?')
        .all(ventaId, tenant.empresaId) as Array<{ producto_id: string | null; cantidad: number }>;

      const reponerStock = this.db.raw.prepare(
        'UPDATE productos SET stock_actual = stock_actual + ? WHERE id = ? AND empresa_id = ?'
      );
      for (const det of detalles) {
        if (det.producto_id) {
          reponerStock.run(det.cantidad, det.producto_id, tenant.empresaId);
        }
      }

      // Marcar venta original como ANULADA
      this.db.raw
        .prepare(`UPDATE ventas SET estado_venta = 'ANULADA' WHERE id = ? AND empresa_id = ?`)
        .run(ventaId, tenant.empresaId);

      const comprobanteId = `cpe_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
      const docAfectadoNumero = `${venta.orig_serie}-${venta.orig_correlativo}`;
      const nombreArchivo = `${venta.ruc}-07-${serieRow.serie}-${correlativoStr}`;
      const codigoMotivo = input.codigoMotivo ?? '01';
      const descripcionMotivo = input.descripcionMotivo ?? 'ANULACION DE LA OPERACION';

      const qrPreview = buildQrOfflinePreview({
        ruc: venta.ruc,
        tipoDoc: '07',
        serie: serieRow.serie,
        correlativo: correlativoStr,
        igv: venta.igv,
        total: venta.total,
        fechaIso: new Date().toISOString(),
        clienteTipoDoc: venta.cli_tipo_doc,
        clienteNumDoc: venta.cli_num_doc,
        hashCpe: '',
      });

      this.db.raw
        .prepare(
          `INSERT INTO comprobantes_sunat (
            id, empresa_id, sucursal_id, venta_id, tipo_documento, serie, correlativo,
            doc_afectado_tipo, doc_afectado_numero, motivo_codigo, motivo_descripcion,
            estado_sunat, nombre_archivo, qr_cadena, proximo_intento_en
          ) VALUES (?, ?, ?, ?, '07', ?, ?, ?, ?, ?, ?, 'PENDIENTE', ?, ?, datetime('now'))`
        )
        .run(
          comprobanteId,
          tenant.empresaId,
          tenant.sucursalId,
          ventaId,
          serieRow.serie,
          correlativoStr,
          venta.orig_tipo,
          docAfectadoNumero,
          codigoMotivo,
          descripcionMotivo,
          nombreArchivo,
          qrPreview
        );

      return {
        comprobanteId,
        ventaId,
        tipoDocumento: '07',
        serie: serieRow.serie,
        correlativo: correlativoStr,
        nombreArchivo,
        docAfectadoNumero,
        estadoSunat: 'PENDIENTE',
      };
    });
  }
}
