import type { SqliteDatabase } from './database.js';
import type { SecretCipher } from '../security/crypto.js';
import { hashPassword } from '../security/password.js';

export interface SeedResult {
  empresaId: string;
  sucursalId: string;
  adminEmail: string;
  adminPassword: string;
  clienteGenericoId: string;
}

export function seedDemoData(db: SqliteDatabase, cipher: SecretCipher): SeedResult {
  const empresaId = 'emp_demo_001';
  const sucursalId = 'suc_demo_001';
  const adminId = 'usr_admin_001';
  const clienteGenericoId = 'cli_varios_001';
  const adminEmail = 'admin@minegocio.pe';
  const adminPassword = 'Admin123!';

  db.withImmediateTransaction(() => {
    const existing = db.raw
      .prepare('SELECT id FROM empresas WHERE id = ?')
      .get(empresaId) as { id: string } | undefined;

    if (existing) {
      return;
    }

    db.raw
      .prepare(
        `INSERT INTO empresas (
          id, ruc, razon_social, nombre_comercial, ubigeo, departamento, provincia, distrito,
          direccion, sol_usuario, sol_clave_enc, sunat_entorno
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        empresaId,
        '20123456789',
        'MI NEGOCIO COMERCIAL S.A.C.',
        'MI NEGOCIO POS',
        '150101',
        'LIMA',
        'LIMA',
        'LIMA',
        'AV. AREQUIPA 1234, LIMA',
        'MODDATOS',
        cipher.encrypt('moddatos'),
        'BETA'
      );

    db.raw
      .prepare(
        `INSERT INTO sucursales (id, empresa_id, codigo_anexo_sunat, nombre, direccion, ubigeo)
         VALUES (?, ?, ?, ?, ?, ?)`
      )
      .run(sucursalId, empresaId, '0000', 'Local Principal', 'AV. AREQUIPA 1234, LIMA', '150101');

    db.raw
      .prepare(
        `INSERT INTO usuarios (id, empresa_id, sucursal_id, email, nombre, password_hash, rol)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        adminId,
        empresaId,
        sucursalId,
        adminEmail,
        'Administrador Principal',
        hashPassword(adminPassword),
        'ADMIN'
      );

    // Series iniciales (Boleta, Factura, Notas)
    const series: Array<[string, string, string]> = [
      ['ser_b001', '03', 'B001'],
      ['ser_f001', '01', 'F001'],
      ['ser_bc01', '07', 'BC01'],
      ['ser_fc01', '07', 'FC01'],
    ];
    const insertSerie = db.raw.prepare(
      `INSERT INTO series_comprobantes (id, empresa_id, sucursal_id, tipo_documento, serie, correlativo_actual)
       VALUES (?, ?, ?, ?, ?, 0)`
    );
    for (const [id, tipo, serie] of series) {
      insertSerie.run(id, empresaId, sucursalId, tipo, serie);
    }

    // Cliente generico obligatorio para Boletas < S/ 700
    db.raw
      .prepare(
        `INSERT INTO clientes (id, empresa_id, tipo_doc, num_doc, razon_social_nombre, direccion)
         VALUES (?, ?, ?, ?, ?, ?)`
      )
      .run(clienteGenericoId, empresaId, '0', '00000000', 'CLIENTES VARIOS', '-');

    // Productos demo cubriendo IGV 10 (Gravado), 20 (Exonerado) y 30 (Inafecto)
    const productos: Array<[string, string, string, string, string, number, string, number]> = [
      ['prod_001', 'P-001', '7750000000011', 'TECLADO MECANICO USB', 'NIU', 59.0, '10', 25],
      ['prod_002', 'P-002', '7750000000028', 'MOUSE INALAMBRICO PRO', 'NIU', 35.0, '10', 40],
      ['prod_003', 'P-003', '7750000000035', 'LIBRO DE CONTABILIDAD PERU', 'NIU', 20.0, '20', 15],
      ['prod_004', 'P-004', '7750000000042', 'SERVICIO CAPACITACION EXENTA', 'ZZ', 50.0, '30', 999],
    ];
    const insertProd = db.raw.prepare(
      `INSERT INTO productos (
        id, empresa_id, codigo_interno, codigo_barras, nombre, unidad_medida,
        precio_venta_unit, tipo_afectacion_igv, stock_actual
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    for (const p of productos) {
      insertProd.run(p[0], empresaId, p[1], p[2], p[3], p[4], p[5], p[6], p[7]);
    }
  });

  return {
    empresaId,
    sucursalId,
    adminEmail,
    adminPassword,
    clienteGenericoId,
  };
}
