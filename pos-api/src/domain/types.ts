export type RolUsuario = 'ADMIN' | 'CAJERO';

export type TipoDocumentoSunat = '01' | '03' | '07' | '08';

export type TipoAfectacionIgv = '10' | '20' | '30';

export type MetodoPago = 'EFECTIVO' | 'YAPE' | 'PLIN' | 'TARJETA' | 'TRANSFERENCIA';

export type EstadoSunat =
  | 'PENDIENTE'
  | 'ACEPTADA'
  | 'OBSERVADA'
  | 'RECHAZADA'
  | 'EXCEPCION'
  | 'ANULADA';

export interface TenantContext {
  empresaId: string;
  sucursalId: string;
  usuarioId: string;
  rol: RolUsuario;
}

export interface GreenterResponse {
  ok: boolean;
  estado_sunat: EstadoSunat;
  nombre_archivo: string;
  hash_cpe: string;
  qr_cadena: string | null;
  sunat: {
    codigo: string | null;
    descripcion: string;
    notas: string[];
  };
  archivos: {
    xml_base64: string | null;
    cdr_zip_base64: string | null;
  };
  error: {
    tipo: string;
    reintentable?: boolean;
    detalle: string;
  } | null;
}
