import { SqliteDatabase } from './database.js';

export function runMigrations(db: SqliteDatabase): void {
  db.raw.exec(`
    CREATE TABLE IF NOT EXISTS empresas (
      id TEXT PRIMARY KEY,
      ruc TEXT NOT NULL UNIQUE,
      razon_social TEXT NOT NULL,
      nombre_comercial TEXT NOT NULL,
      ubigeo TEXT NOT NULL DEFAULT '150101',
      departamento TEXT NOT NULL DEFAULT 'LIMA',
      provincia TEXT NOT NULL DEFAULT 'LIMA',
      distrito TEXT NOT NULL DEFAULT 'LIMA',
      direccion TEXT NOT NULL,
      sol_usuario TEXT,
      sol_clave_enc TEXT,
      cert_formato TEXT DEFAULT 'PEM',
      cert_contenido_enc TEXT,
      cert_clave_enc TEXT,
      sunat_entorno TEXT NOT NULL DEFAULT 'BETA' CHECK (sunat_entorno IN ('BETA', 'PRODUCCION')),
      leyenda_amazonia INTEGER NOT NULL DEFAULT 0,
      activo INTEGER NOT NULL DEFAULT 1,
      creado_en TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS sucursales (
      id TEXT PRIMARY KEY,
      empresa_id TEXT NOT NULL REFERENCES empresas(id),
      codigo_anexo_sunat TEXT NOT NULL DEFAULT '0000',
      nombre TEXT NOT NULL,
      direccion TEXT NOT NULL,
      ubigeo TEXT NOT NULL DEFAULT '150101',
      activo INTEGER NOT NULL DEFAULT 1,
      creado_en TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_sucursales_empresa ON sucursales(empresa_id);

    CREATE TABLE IF NOT EXISTS usuarios (
      id TEXT PRIMARY KEY,
      empresa_id TEXT NOT NULL REFERENCES empresas(id),
      sucursal_id TEXT NOT NULL REFERENCES sucursales(id),
      email TEXT NOT NULL,
      nombre TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      rol TEXT NOT NULL CHECK (rol IN ('ADMIN', 'CAJERO')),
      activo INTEGER NOT NULL DEFAULT 1,
      creado_en TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE (empresa_id, email)
    );
    CREATE INDEX IF NOT EXISTS idx_usuarios_empresa ON usuarios(empresa_id);

    CREATE TABLE IF NOT EXISTS series_comprobantes (
      id TEXT PRIMARY KEY,
      empresa_id TEXT NOT NULL REFERENCES empresas(id),
      sucursal_id TEXT NOT NULL REFERENCES sucursales(id),
      tipo_documento TEXT NOT NULL CHECK (tipo_documento IN ('01', '03', '07', '08')),
      serie TEXT NOT NULL,
      correlativo_actual INTEGER NOT NULL DEFAULT 0,
      activo INTEGER NOT NULL DEFAULT 1,
      UNIQUE (empresa_id, tipo_documento, serie)
    );
    CREATE INDEX IF NOT EXISTS idx_series_empresa_sucursal ON series_comprobantes(empresa_id, sucursal_id);

    CREATE TABLE IF NOT EXISTS productos (
      id TEXT PRIMARY KEY,
      empresa_id TEXT NOT NULL REFERENCES empresas(id),
      codigo_interno TEXT NOT NULL,
      codigo_barras TEXT,
      nombre TEXT NOT NULL,
      unidad_medida TEXT NOT NULL DEFAULT 'NIU',
      precio_venta_unit REAL NOT NULL,
      tipo_afectacion_igv TEXT NOT NULL DEFAULT '10' CHECK (tipo_afectacion_igv IN ('10', '20', '30')),
      stock_actual REAL NOT NULL DEFAULT 0,
      activo INTEGER NOT NULL DEFAULT 1,
      creado_en TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE (empresa_id, codigo_interno)
    );
    CREATE INDEX IF NOT EXISTS idx_productos_empresa_nombre ON productos(empresa_id, nombre);
    CREATE INDEX IF NOT EXISTS idx_productos_empresa_barcode ON productos(empresa_id, codigo_barras);

    CREATE TABLE IF NOT EXISTS clientes (
      id TEXT PRIMARY KEY,
      empresa_id TEXT NOT NULL REFERENCES empresas(id),
      tipo_doc TEXT NOT NULL CHECK (tipo_doc IN ('0', '1', '4', '6', '7')),
      num_doc TEXT NOT NULL,
      razon_social_nombre TEXT NOT NULL,
      direccion TEXT,
      email TEXT,
      creado_en TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE (empresa_id, tipo_doc, num_doc)
    );
    CREATE INDEX IF NOT EXISTS idx_clientes_empresa ON clientes(empresa_id);

    CREATE TABLE IF NOT EXISTS cajas_turnos (
      id TEXT PRIMARY KEY,
      empresa_id TEXT NOT NULL REFERENCES empresas(id),
      sucursal_id TEXT NOT NULL REFERENCES sucursales(id),
      usuario_id TEXT NOT NULL REFERENCES usuarios(id),
      monto_apertura REAL NOT NULL DEFAULT 0,
      monto_cierre_esperado REAL,
      monto_cierre_real REAL,
      estado TEXT NOT NULL DEFAULT 'ABIERTA' CHECK (estado IN ('ABIERTA', 'CERRADA')),
      abierta_en TEXT NOT NULL DEFAULT (datetime('now')),
      cerrada_en TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_cajas_empresa_estado ON cajas_turnos(empresa_id, sucursal_id, estado);

    CREATE TABLE IF NOT EXISTS ventas (
      id TEXT PRIMARY KEY,
      empresa_id TEXT NOT NULL REFERENCES empresas(id),
      sucursal_id TEXT NOT NULL REFERENCES sucursales(id),
      caja_turno_id TEXT NOT NULL REFERENCES cajas_turnos(id),
      usuario_id TEXT NOT NULL REFERENCES usuarios(id),
      cliente_id TEXT NOT NULL REFERENCES clientes(id),
      fecha_emision TEXT NOT NULL,
      moneda TEXT NOT NULL DEFAULT 'PEN',
      op_gravadas REAL NOT NULL DEFAULT 0,
      op_exoneradas REAL NOT NULL DEFAULT 0,
      op_inafectas REAL NOT NULL DEFAULT 0,
      igv REAL NOT NULL DEFAULT 0,
      total REAL NOT NULL,
      vuelto_total REAL NOT NULL DEFAULT 0,
      estado_venta TEXT NOT NULL DEFAULT 'COMPLETADA' CHECK (estado_venta IN ('COMPLETADA', 'ANULADA')),
      creado_en TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_ventas_empresa_fecha ON ventas(empresa_id, fecha_emision);

    CREATE TABLE IF NOT EXISTS venta_detalles (
      id TEXT PRIMARY KEY,
      empresa_id TEXT NOT NULL REFERENCES empresas(id),
      venta_id TEXT NOT NULL REFERENCES ventas(id) ON DELETE CASCADE,
      producto_id TEXT REFERENCES productos(id),
      codigo TEXT NOT NULL,
      descripcion TEXT NOT NULL,
      unidad_medida TEXT NOT NULL DEFAULT 'NIU',
      cantidad REAL NOT NULL,
      tipo_afectacion_igv TEXT NOT NULL CHECK (tipo_afectacion_igv IN ('10', '20', '30')),
      porcentaje_igv REAL NOT NULL DEFAULT 18,
      mto_valor_unitario REAL NOT NULL,
      mto_valor_venta REAL NOT NULL,
      mto_base_igv REAL NOT NULL,
      igv_item REAL NOT NULL,
      mto_precio_unitario REAL NOT NULL,
      total_item REAL NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_venta_detalles_empresa_venta ON venta_detalles(empresa_id, venta_id);

    CREATE TABLE IF NOT EXISTS venta_pagos (
      id TEXT PRIMARY KEY,
      empresa_id TEXT NOT NULL REFERENCES empresas(id),
      venta_id TEXT NOT NULL REFERENCES ventas(id) ON DELETE CASCADE,
      metodo TEXT NOT NULL CHECK (metodo IN ('EFECTIVO', 'YAPE', 'PLIN', 'TARJETA', 'TRANSFERENCIA')),
      monto REAL NOT NULL,
      referencia TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_venta_pagos_empresa_venta ON venta_pagos(empresa_id, venta_id);

    CREATE TABLE IF NOT EXISTS comprobantes_sunat (
      id TEXT PRIMARY KEY,
      empresa_id TEXT NOT NULL REFERENCES empresas(id),
      sucursal_id TEXT NOT NULL REFERENCES sucursales(id),
      venta_id TEXT NOT NULL REFERENCES ventas(id),
      tipo_documento TEXT NOT NULL CHECK (tipo_documento IN ('01', '03', '07', '08')),
      serie TEXT NOT NULL,
      correlativo TEXT NOT NULL,
      doc_afectado_tipo TEXT,
      doc_afectado_numero TEXT,
      motivo_codigo TEXT,
      motivo_descripcion TEXT,
      estado_sunat TEXT NOT NULL DEFAULT 'PENDIENTE'
        CHECK (estado_sunat IN ('PENDIENTE', 'ACEPTADA', 'OBSERVADA', 'RECHAZADA', 'EXCEPCION', 'ANULADA')),
      nombre_archivo TEXT NOT NULL,
      hash_cpe TEXT,
      qr_cadena TEXT,
      xml_firmado_base64 TEXT,
      cdr_zip_base64 TEXT,
      sunat_codigo TEXT,
      sunat_descripcion TEXT,
      sunat_notas_json TEXT NOT NULL DEFAULT '[]',
      intentos INTEGER NOT NULL DEFAULT 0,
      proximo_intento_en TEXT,
      actualizado_en TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE (empresa_id, tipo_documento, serie, correlativo)
    );
    CREATE INDEX IF NOT EXISTS idx_comprobantes_cola ON comprobantes_sunat(empresa_id, estado_sunat, proximo_intento_en);

    CREATE TABLE IF NOT EXISTS sunat_cola_eventos (
      id TEXT PRIMARY KEY,
      empresa_id TEXT NOT NULL REFERENCES empresas(id),
      comprobante_id TEXT NOT NULL REFERENCES comprobantes_sunat(id) ON DELETE CASCADE,
      accion TEXT NOT NULL CHECK (accion IN ('FIRMAR', 'ENVIAR', 'REENVIAR')),
      estado_resultante TEXT NOT NULL,
      sunat_codigo TEXT,
      mensaje TEXT,
      duracion_ms INTEGER NOT NULL DEFAULT 0,
      creado_en TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_cola_eventos_comp ON sunat_cola_eventos(empresa_id, comprobante_id);
  `);
}
