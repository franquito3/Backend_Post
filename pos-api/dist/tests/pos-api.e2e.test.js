import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { loadEnv } from '../config/env.js';
import { buildApp } from '../app.js';
import { seedDemoData } from '../infrastructure/db/seed.js';
describe('POS API - Flujo E2E Offline-First + SUNAT', () => {
    let ctx = null;
    afterEach(async () => {
        if (ctx) {
            await ctx.app.close();
            ctx = null;
        }
    });
    it('ejecuta flujo completo: login, caja, venta mixta IGV 10/20/30, correlativos atomicos y reintento sin duplicar', async () => {
        const emitirCalls = [];
        const reenviarCalls = [];
        // Mock Greenter: en /emitir firma pero simula caida de red (EXCEPCION con XML firmado),
        // y en /reenviar-xml acepta el mismo XML (ACEPTADA).
        const mockGreenter = {
            async emitir(payload) {
                emitirCalls.push(payload);
                const comp = payload.comprobante;
                const emp = payload.empresa;
                const nombre = `${emp.ruc}-${comp.tipo_documento}-${comp.serie}-${comp.correlativo}`;
                return {
                    ok: false,
                    estado_sunat: 'EXCEPCION',
                    nombre_archivo: nombre,
                    hash_cpe: 'HASH_FIRMA_UNICA_ABC123=',
                    qr_cadena: `${emp.ruc}|${comp.tipo_documento}|${comp.serie}|${comp.correlativo}|18.00|188.00|2026-12-20|0|00000000|HASH_FIRMA_UNICA_ABC123=|`,
                    sunat: {
                        codigo: 'HTTP_TIMEOUT',
                        descripcion: 'Sin conexion a SUNAT',
                        notas: [],
                    },
                    archivos: {
                        xml_base64: Buffer.from(`<Invoice>${nombre}</Invoice>`).toString('base64'),
                        cdr_zip_base64: null,
                    },
                    error: {
                        tipo: 'NETWORK_OR_SUNAT_EXCEPTION',
                        reintentable: true,
                        detalle: 'Timeout simulado',
                    },
                };
            },
            async reenviarXml(payload) {
                reenviarCalls.push(payload);
                return {
                    ok: true,
                    estado_sunat: 'ACEPTADA',
                    nombre_archivo: String(payload.nombre_archivo),
                    hash_cpe: 'HASH_FIRMA_UNICA_ABC123=',
                    qr_cadena: null,
                    sunat: {
                        codigo: '0',
                        descripcion: 'Comprobante aceptado por SUNAT',
                        notas: [],
                    },
                    archivos: {
                        xml_base64: String(payload.xml_base64),
                        cdr_zip_base64: Buffer.from('CDR-ZIP-DEMO').toString('base64'),
                    },
                    error: null,
                };
            },
        };
        const env = loadEnv({
            DB_PATH: ':memory:',
            POS_OFFLINE_SIGN_ONLY: 'false',
            SUNAT_WORKER_INTERVAL_MS: '0',
        });
        ctx = await buildApp(env, { greenterClient: mockGreenter, logger: false });
        const seed = seedDemoData(ctx.db, ctx.cipher);
        // 1. Login
        const loginRes = await ctx.app.inject({
            method: 'POST',
            url: '/api/auth/login',
            payload: { email: seed.adminEmail, password: seed.adminPassword },
        });
        assert.equal(loginRes.statusCode, 200);
        const { token } = loginRes.json();
        const authHeaders = { authorization: `Bearer ${token}` };
        // 2. Configurar certificado cifrado para la empresa
        const cfgRes = await ctx.app.inject({
            method: 'PUT',
            url: '/api/empresa/sunat-config',
            headers: authHeaders,
            payload: {
                certFormato: 'PEM',
                certContenidoBase64: Buffer.from('FAKE-CERT-PEM-FOR-TEST').toString('base64'),
            },
        });
        assert.equal(cfgRes.statusCode, 200);
        // 3. Abrir caja con S/ 100
        const abrirRes = await ctx.app.inject({
            method: 'POST',
            url: '/api/caja/abrir',
            headers: authHeaders,
            payload: { montoApertura: 100 },
        });
        assert.equal(abrirRes.statusCode, 201);
        // 4. Registrar Venta #1 (IGV 10 + Exonerado 20 + Inafecto 30) con pago mixto Yape + Efectivo
        // 2x Teclado (S/ 59 c/u = 118 gravado: 100 base + 18 IGV)
        // 1x Libro (S/ 20 exonerado)
        // 1x Servicio (S/ 50 inafecto)
        // Total = S/ 188.00 | Pago: Yape S/ 100 + Efectivo S/ 100 => Vuelto S/ 12.00
        const venta1Res = await ctx.app.inject({
            method: 'POST',
            url: '/api/ventas',
            headers: authHeaders,
            payload: {
                tipoDocumento: '03',
                emitirEnLinea: true,
                items: [
                    { productoId: 'prod_001', cantidad: 2 },
                    { productoId: 'prod_003', cantidad: 1 },
                    { productoId: 'prod_004', cantidad: 1 },
                ],
                pagos: [
                    { metodo: 'YAPE', monto: 100, referencia: 'OP-998877' },
                    { metodo: 'EFECTIVO', monto: 100 },
                ],
            },
        });
        assert.equal(venta1Res.statusCode, 201);
        const v1 = venta1Res.json().venta;
        assert.equal(v1.serie, 'B001');
        assert.equal(v1.correlativo, '00000001');
        assert.equal(v1.opGravadas, 100);
        assert.equal(v1.opExoneradas, 20);
        assert.equal(v1.opInafectas, 50);
        assert.equal(v1.igv, 18);
        assert.equal(v1.total, 188);
        assert.equal(v1.vueltoTotal, 12);
        assert.equal(v1.estadoSunat, 'EXCEPCION');
        assert.equal(v1.hashCpe, 'HASH_FIRMA_UNICA_ABC123=');
        assert.equal(emitirCalls.length, 1);
        // 5. Reintentar el comprobante: debe llamar /reenviar-xml (NUNCA /emitir ni cambiar correlativo)
        const retryRes = await ctx.app.inject({
            method: 'POST',
            url: `/api/sunat/comprobantes/${v1.comprobanteId}/reintentar`,
            headers: authHeaders,
        });
        assert.equal(retryRes.statusCode, 200);
        assert.equal(retryRes.json().estadoSunat, 'ACEPTADA');
        assert.equal(emitirCalls.length, 1);
        assert.equal(reenviarCalls.length, 1);
        assert.equal(reenviarCalls[0].nombre_archivo, '20123456789-03-B001-00000001');
        // 6. Registrar Venta #2 y verificar correlativo atomico consecutivo (00000002)
        const venta2Res = await ctx.app.inject({
            method: 'POST',
            url: '/api/ventas',
            headers: authHeaders,
            payload: {
                tipoDocumento: '03',
                items: [{ productoId: 'prod_002', cantidad: 1 }],
                pagos: [{ metodo: 'PLIN', monto: 35 }],
            },
        });
        assert.equal(venta2Res.statusCode, 201);
        assert.equal(venta2Res.json().venta.correlativo, '00000002');
        // 7. Obtener Ticket 80mm/58mm con QR y monto en letras
        const ticketRes = await ctx.app.inject({
            method: 'GET',
            url: `/api/ventas/${v1.ventaId}/ticket`,
            headers: authHeaders,
        });
        assert.equal(ticketRes.statusCode, 200);
        const ticket = ticketRes.json().ticket;
        assert.equal(ticket.estado_sunat, 'ACEPTADA');
        assert.equal(ticket.hash_cpe, 'HASH_FIRMA_UNICA_ABC123=');
        assert.equal(ticket.monto_letras, 'CIENTO OCHENTA Y OCHO CON 00/100 SOLES');
        assert.equal(ticket.pagos.length, 2);
        // 8. Emitir Nota de Credito (07) para anular Venta #2 (B001-00000002) y reponer stock
        const ncRes = await ctx.app.inject({
            method: 'POST',
            url: `/api/ventas/${venta2Res.json().venta.ventaId}/nota-credito`,
            headers: authHeaders,
            payload: { codigoMotivo: '01', descripcionMotivo: 'ANULACION DE LA OPERACION' },
        });
        assert.equal(ncRes.statusCode, 201);
        const nc = ncRes.json().notaCredito;
        assert.equal(nc.tipoDocumento, '07');
        assert.equal(nc.serie, 'BC01');
        assert.equal(nc.correlativo, '00000001');
        assert.equal(nc.docAfectadoNumero, 'B001-00000002');
        // Verificar resumen de caja (solo 1 venta completada: v1 por S/ 188, 1 anulada: v2)
        const resumenRes = await ctx.app.inject({
            method: 'GET',
            url: '/api/caja/resumen',
            headers: authHeaders,
        });
        assert.equal(resumenRes.statusCode, 200);
        assert.equal(resumenRes.json().resumen.totales.cantidad_ventas, 1);
        assert.equal(resumenRes.json().resumen.totales.cantidad_anuladas, 1);
        // 9. Cerrar caja y verificar arqueo de efectivo:
        // Apertura (100) + Efectivo recibido en v1 (100) - Vuelto entregado en v1 (12) = S/ 188.00 esperado
        const cierreRes = await ctx.app.inject({
            method: 'POST',
            url: '/api/caja/cerrar',
            headers: authHeaders,
            payload: { montoCierreReal: 188 },
        });
        assert.equal(cierreRes.statusCode, 200);
        assert.equal(cierreRes.json().montoCierreEsperado, 188);
        assert.equal(cierreRes.json().diferencia, 0);
    });
});
