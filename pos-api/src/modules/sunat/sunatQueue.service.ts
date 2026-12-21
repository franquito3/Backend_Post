import crypto from 'node:crypto';
import type { SqliteDatabase } from '../../infrastructure/db/database.js';
import type { SecretCipher } from '../../infrastructure/security/crypto.js';
import type { GreenterClient } from '../../infrastructure/sunat/greenterClient.js';
import { montoEnLetras } from '../../domain/taxCalculator.js';
import type { EstadoSunat, GreenterResponse } from '../../domain/types.js';

interface ComprobantePendienteRow {
  id: string;
  empresa_id: string;
  sucursal_id: string;
  venta_id: string;
  tipo_documento: string;
  serie: string;
  correlativo: string;
  doc_afectado_tipo: string | null;
  doc_afectado_numero: string | null;
  motivo_codigo: string | null;
  motivo_descripcion: string | null;
  estado_sunat: EstadoSunat;
  nombre_archivo: string;
  xml_firmado_base64: string | null;
  intentos: number;
}

export class SunatQueueService {
  constructor(
    private readonly db: SqliteDatabase,
    private readonly cipher: SecretCipher,
    private readonly greenterClient: GreenterClient
  ) {}

  /**
   * Procesa un comprobante puntual:
   * - Si aun no tiene XML firmado: llama a POST /emitir (con solo_firmar opcional).
   * - Si YA tiene XML firmado: NUNCA vuelve a firmar ni cambia correlativo; llama a POST /reenviar-xml.
   */
  public async procesarComprobante(
    empresaId: string,
    comprobanteId: string,
    options?: { soloFirmar?: boolean }
  ): Promise<{ estadoSunat: EstadoSunat; hashCpe: string | null; qrCadena: string | null; codigo: string | null; descripcion: string }> {
    const comp = this.db.raw
      .prepare(
        `SELECT id, empresa_id, sucursal_id, venta_id, tipo_documento, serie, correlativo,
                doc_afectado_tipo, doc_afectado_numero, motivo_codigo, motivo_descripcion,
                estado_sunat, nombre_archivo, xml_firmado_base64, intentos
         FROM comprobantes_sunat
         WHERE id = ? AND empresa_id = ?`
      )
      .get(comprobanteId, empresaId) as ComprobantePendienteRow | undefined;

    if (!comp) {
      throw new Error('Comprobante no encontrado para esta empresa.');
    }

    if (comp.estado_sunat === 'ACEPTADA' || comp.estado_sunat === 'OBSERVADA' || comp.estado_sunat === 'ANULADA') {
      return {
        estadoSunat: comp.estado_sunat,
        hashCpe: null,
        qrCadena: null,
        codigo: null,
        descripcion: `El comprobante ya se encuentra en estado ${comp.estado_sunat}.`,
      };
    }

    const empresa = this.db.raw
      .prepare(
        `SELECT ruc, razon_social, nombre_comercial, ubigeo, departamento, provincia, distrito,
                direccion, sol_usuario, sol_clave_enc, cert_formato, cert_contenido_enc,
                cert_clave_enc, sunat_entorno, leyenda_amazonia
         FROM empresas WHERE id = ?`
      )
      .get(empresaId) as
      | {
          ruc: string;
          razon_social: string;
          nombre_comercial: string;
          ubigeo: string;
          departamento: string;
          provincia: string;
          distrito: string;
          direccion: string;
          sol_usuario: string | null;
          sol_clave_enc: string | null;
          cert_formato: string | null;
          cert_contenido_enc: string | null;
          cert_clave_enc: string | null;
          sunat_entorno: string;
          leyenda_amazonia: number;
        }
      | undefined;

    if (!empresa || !empresa.sol_usuario || !empresa.sol_clave_enc) {
      this.registrarEvento(empresaId, comp.id, 'ENVIAR', 'PENDIENTE', 'MISSING_CONFIG', 'Faltan credenciales SOL configuradas.', 0);
      return {
        estadoSunat: 'PENDIENTE',
        hashCpe: null,
        qrCadena: null,
        codigo: 'MISSING_CONFIG',
        descripcion: 'Empresa sin credenciales SOL configuradas. Queda en PENDIENTE.',
      };
    }

    const solClave = this.cipher.decrypt(empresa.sol_clave_enc);
    const startMs = Date.now();
    let response: GreenterResponse;
    let accion: 'FIRMAR' | 'ENVIAR' | 'REENVIAR';

    // Si ya tenemos XML firmado, SIEMPRE reenviamos el mismo XML (regla de oro: nunca regenerar)
    if (comp.xml_firmado_base64 && !options?.soloFirmar) {
      accion = 'REENVIAR';
      response = await this.greenterClient.reenviarXml({
        opciones: { entorno: empresa.sunat_entorno },
        empresa: {
          ruc: empresa.ruc,
          sol: { usuario: empresa.sol_usuario, clave: solClave },
        },
        nombre_archivo: comp.nombre_archivo,
        xml_base64: comp.xml_firmado_base64,
      });
    } else {
      if (!empresa.cert_contenido_enc) {
        this.registrarEvento(empresaId, comp.id, 'FIRMAR', 'PENDIENTE', 'MISSING_CERT', 'Falta certificado digital.', 0);
        return {
          estadoSunat: 'PENDIENTE',
          hashCpe: null,
          qrCadena: null,
          codigo: 'MISSING_CERT',
          descripcion: 'Empresa sin certificado digital configurado. Queda en PENDIENTE.',
        };
      }

      const certBase64 = this.cipher.decrypt(empresa.cert_contenido_enc);
      const certClave = empresa.cert_clave_enc ? this.cipher.decrypt(empresa.cert_clave_enc) : null;

      const venta = this.db.raw
        .prepare(
          `SELECT v.fecha_emision, v.moneda, v.op_gravadas, v.op_exoneradas, v.op_inafectas, v.igv, v.total,
                  s.codigo_anexo_sunat,
                  c.tipo_doc AS cli_tipo_doc, c.num_doc AS cli_num_doc,
                  c.razon_social_nombre AS cli_razon_social, c.direccion AS cli_direccion
           FROM ventas v
           JOIN sucursales s ON s.id = v.sucursal_id AND s.empresa_id = v.empresa_id
           JOIN clientes c ON c.id = v.cliente_id AND c.empresa_id = v.empresa_id
           WHERE v.id = ? AND v.empresa_id = ?`
        )
        .get(comp.venta_id, empresaId) as {
        fecha_emision: string;
        moneda: string;
        op_gravadas: number;
        op_exoneradas: number;
        op_inafectas: number;
        igv: number;
        total: number;
        codigo_anexo_sunat: string;
        cli_tipo_doc: string;
        cli_num_doc: string;
        cli_razon_social: string;
        cli_direccion: string | null;
      };

      const detalles = this.db.raw
        .prepare(
          `SELECT codigo, unidad_medida, cantidad, descripcion, tipo_afectacion_igv,
                  porcentaje_igv, mto_valor_unitario, mto_valor_venta, mto_base_igv,
                  igv_item, mto_precio_unitario
           FROM venta_detalles
           WHERE venta_id = ? AND empresa_id = ?`
        )
        .all(comp.venta_id, empresaId) as Array<{
        codigo: string;
        unidad_medida: string;
        cantidad: number;
        descripcion: string;
        tipo_afectacion_igv: string;
        porcentaje_igv: number;
        mto_valor_unitario: number;
        mto_valor_venta: number;
        mto_base_igv: number;
        igv_item: number;
        mto_precio_unitario: number;
      }>;

      const leyendas: Array<{ code: string; value: string }> = [
        { code: '1000', value: montoEnLetras(venta.total, venta.moneda) },
      ];
      if (empresa.leyenda_amazonia === 1) {
        leyendas.push({ code: '2001', value: 'BIENES TRANSFERIDOS EN LA AMAZONIA PARA SER CONSUMIDOS EN LA MISMA' });
      }

      const valorVenta = Number((venta.op_gravadas + venta.op_exoneradas + venta.op_inafectas).toFixed(2));
      accion = options?.soloFirmar ? 'FIRMAR' : 'ENVIAR';

      response = await this.greenterClient.emitir({
        opciones: {
          entorno: empresa.sunat_entorno,
          solo_firmar: Boolean(options?.soloFirmar),
        },
        empresa: {
          ruc: empresa.ruc,
          razon_social: empresa.razon_social,
          nombre_comercial: empresa.nombre_comercial,
          direccion: {
            ubigeo: empresa.ubigeo,
            departamento: empresa.departamento,
            provincia: empresa.provincia,
            distrito: empresa.distrito,
            direccion: empresa.direccion,
            codigo_local: venta.codigo_anexo_sunat ?? '0000',
          },
          sol: { usuario: empresa.sol_usuario, clave: solClave },
          certificado: {
            formato: empresa.cert_formato ?? 'PEM',
            contenido_base64: certBase64,
            clave: certClave,
          },
        },
        comprobante: {
          ubl_version: '2.1',
          tipo_operacion: '0101',
          tipo_documento: comp.tipo_documento,
          serie: comp.serie,
          correlativo: comp.correlativo,
          fecha_emision: comp.tipo_documento === '07' ? new Date().toISOString() : venta.fecha_emision,
          tipo_moneda: venta.moneda,
          forma_pago: { tipo: 'Contado' },
          ...(comp.tipo_documento === '07'
            ? {
                documento_afectado: {
                  tipo_documento: comp.doc_afectado_tipo ?? '03',
                  serie_correlativo: comp.doc_afectado_numero ?? '',
                  codigo_motivo: comp.motivo_codigo ?? '01',
                  descripcion_motivo: comp.motivo_descripcion ?? 'ANULACION DE LA OPERACION',
                },
              }
            : {}),
          cliente: {
            tipo_doc: venta.cli_tipo_doc,
            num_doc: venta.cli_num_doc,
            razon_social: venta.cli_razon_social,
            direccion: venta.cli_direccion ?? '',
          },
          totales: {
            mto_oper_gravadas: venta.op_gravadas,
            mto_oper_exoneradas: venta.op_exoneradas,
            mto_oper_inafectas: venta.op_inafectas,
            mto_igv: venta.igv,
            total_impuestos: venta.igv,
            valor_venta: valorVenta,
            sub_total: venta.total,
            mto_imp_venta: venta.total,
          },
          items: detalles.map((d) => ({
            codigo: d.codigo,
            unidad: d.unidad_medida,
            cantidad: d.cantidad,
            descripcion: d.descripcion,
            mto_valor_unitario: d.mto_valor_unitario,
            mto_valor_venta: d.mto_valor_venta,
            mto_base_igv: d.mto_base_igv,
            porcentaje_igv: d.porcentaje_igv,
            igv: d.igv_item,
            tipo_afectacion_igv: d.tipo_afectacion_igv,
            total_impuestos: d.igv_item,
            mto_precio_unitario: d.mto_precio_unitario,
          })),
          leyendas,
        },
      });
    }

    const duracionMs = Date.now() - startMs;
    const nuevoEstado: EstadoSunat = response.estado_sunat ?? 'EXCEPCION';
    const nuevosIntentos = comp.intentos + 1;

    // Backoff exponencial simple para PENDIENTE / EXCEPCION (30s, 60s, 120s... max 30min)
    const delaySeg = Math.min(30 * Math.pow(2, Math.min(nuevosIntentos - 1, 6)), 1800);
    const debeReintentar = nuevoEstado === 'PENDIENTE' || nuevoEstado === 'EXCEPCION';

    this.db.withImmediateTransaction(() => {
      this.db.raw
        .prepare(
          `UPDATE comprobantes_sunat
           SET estado_sunat = ?,
               hash_cpe = COALESCE(NULLIF(?, ''), hash_cpe),
               qr_cadena = COALESCE(NULLIF(?, ''), qr_cadena),
               xml_firmado_base64 = COALESCE(NULLIF(?, ''), xml_firmado_base64),
               cdr_zip_base64 = COALESCE(NULLIF(?, ''), cdr_zip_base64),
               sunat_codigo = ?,
               sunat_descripcion = ?,
               sunat_notas_json = ?,
               intentos = ?,
               proximo_intento_en = CASE WHEN ? = 1 THEN datetime('now', '+' || ? || ' seconds') ELSE NULL END,
               actualizado_en = datetime('now')
           WHERE id = ? AND empresa_id = ?`
        )
        .run(
          nuevoEstado,
          response.hash_cpe ?? '',
          response.qr_cadena ?? '',
          response.archivos?.xml_base64 ?? '',
          response.archivos?.cdr_zip_base64 ?? '',
          response.sunat?.codigo ?? null,
          response.sunat?.descripcion ?? response.error?.detalle ?? null,
          JSON.stringify(response.sunat?.notas ?? []),
          nuevosIntentos,
          debeReintentar ? 1 : 0,
          delaySeg,
          comp.id,
          empresaId
        );

      this.registrarEvento(
        empresaId,
        comp.id,
        accion,
        nuevoEstado,
        response.sunat?.codigo ?? null,
        response.sunat?.descripcion ?? response.error?.detalle ?? '',
        duracionMs
      );
    });

    return {
      estadoSunat: nuevoEstado,
      hashCpe: response.hash_cpe || null,
      qrCadena: response.qr_cadena || null,
      codigo: response.sunat?.codigo ?? null,
      descripcion: response.sunat?.descripcion ?? response.error?.detalle ?? '',
    };
  }

  /**
   * Procesa en lote los comprobantes PENDIENTE o EXCEPCION cuyo proximo_intento_en ya vencio.
   */
  public async procesarColaPendiente(empresaId?: string, limite = 20): Promise<{ procesados: number; resultados: Array<{ comprobanteId: string; estadoSunat: EstadoSunat }> }> {
    const rows = empresaId
      ? (this.db.raw
          .prepare(
            `SELECT id, empresa_id FROM comprobantes_sunat
             WHERE empresa_id = ?
               AND estado_sunat IN ('PENDIENTE', 'EXCEPCION')
               AND (proximo_intento_en IS NULL OR proximo_intento_en <= datetime('now'))
             ORDER BY actualizado_en ASC LIMIT ?`
          )
          .all(empresaId, limite) as Array<{ id: string; empresa_id: string }>)
      : (this.db.raw
          .prepare(
            `SELECT id, empresa_id FROM comprobantes_sunat
             WHERE estado_sunat IN ('PENDIENTE', 'EXCEPCION')
               AND (proximo_intento_en IS NULL OR proximo_intento_en <= datetime('now'))
             ORDER BY actualizado_en ASC LIMIT ?`
          )
          .all(limite) as Array<{ id: string; empresa_id: string }>);

    const resultados: Array<{ comprobanteId: string; estadoSunat: EstadoSunat }> = [];
    for (const row of rows) {
      const res = await this.procesarComprobante(row.empresa_id, row.id, { soloFirmar: false });
      resultados.push({ comprobanteId: row.id, estadoSunat: res.estadoSunat });
    }

    return { procesados: resultados.length, resultados };
  }

  private registrarEvento(
    empresaId: string,
    comprobanteId: string,
    accion: 'FIRMAR' | 'ENVIAR' | 'REENVIAR',
    estadoResultante: EstadoSunat,
    sunatCodigo: string | null,
    mensaje: string,
    duracionMs: number
  ): void {
    this.db.raw
      .prepare(
        `INSERT INTO sunat_cola_eventos (
          id, empresa_id, comprobante_id, accion, estado_resultante, sunat_codigo, mensaje, duracion_ms
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        `evt_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`,
        empresaId,
        comprobanteId,
        accion,
        estadoResultante,
        sunatCodigo,
        mensaje,
        duracionMs
      );
  }
}
