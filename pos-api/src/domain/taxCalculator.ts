import type { TipoAfectacionIgv } from './types.js';

export interface ItemCalculoInput {
  productoId: string | null;
  codigo: string;
  descripcion: string;
  unidadMedida: string;
  cantidad: number;
  precioUnitarioConIgv: number;
  tipoAfectacionIgv: TipoAfectacionIgv;
}

export interface ItemCalculado extends ItemCalculoInput {
  porcentajeIgv: number;
  mtoValorUnitario: number;
  mtoValorVenta: number;
  mtoBaseIgv: number;
  igvItem: number;
  mtoPrecioUnitario: number;
  totalItem: number;
}

export interface TotalesCalculados {
  opGravadas: number;
  opExoneradas: number;
  opInafectas: number;
  igv: number;
  valorVenta: number;
  subTotal: number;
  total: number;
  items: ItemCalculado[];
}

export function round2(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

export function round6(value: number): number {
  return Math.round((value + Number.EPSILON) * 1_000_000) / 1_000_000;
}

/**
 * Calcula montos UBL 2.1 (Peru) a partir de precios de venta con IGV incluido (estandar POS retail).
 * - '10': Gravado - Operacion Onerosa (18% IGV)
 * - '20': Exonerado - Operacion Onerosa (0% IGV)
 * - '30': Inafecto - Operacion Onerosa (0% IGV)
 */
export function calcularTotalesVenta(inputs: ItemCalculoInput[], igvRate = 0.18): TotalesCalculados {
  let opGravadas = 0;
  let opExoneradas = 0;
  let opInafectas = 0;
  let igvTotal = 0;

  const items: ItemCalculado[] = inputs.map((item) => {
    const esGravado = item.tipoAfectacionIgv === '10';
    const porcentajeIgv = esGravado ? round2(igvRate * 100) : 0;
    const totalItem = round2(item.cantidad * item.precioUnitarioConIgv);

    let mtoValorVenta: number;
    let igvItem: number;
    let mtoValorUnitario: number;

    if (esGravado) {
      mtoValorVenta = round2(totalItem / (1 + igvRate));
      igvItem = round2(totalItem - mtoValorVenta);
      mtoValorUnitario = round6(item.precioUnitarioConIgv / (1 + igvRate));
      opGravadas = round2(opGravadas + mtoValorVenta);
      igvTotal = round2(igvTotal + igvItem);
    } else {
      mtoValorVenta = totalItem;
      igvItem = 0;
      mtoValorUnitario = round6(item.precioUnitarioConIgv);
      if (item.tipoAfectacionIgv === '20') {
        opExoneradas = round2(opExoneradas + mtoValorVenta);
      } else {
        opInafectas = round2(opInafectas + mtoValorVenta);
      }
    }

    return {
      ...item,
      porcentajeIgv,
      mtoValorUnitario,
      mtoValorVenta,
      mtoBaseIgv: mtoValorVenta,
      igvItem,
      mtoPrecioUnitario: round2(item.precioUnitarioConIgv),
      totalItem,
    };
  });

  const valorVenta = round2(opGravadas + opExoneradas + opInafectas);
  const total = round2(valorVenta + igvTotal);

  return {
    opGravadas,
    opExoneradas,
    opInafectas,
    igv: igvTotal,
    valorVenta,
    subTotal: total,
    total,
    items,
  };
}

// --- Conversor de monto a letras para Leyenda SUNAT 1000 ---

const UNIDADES = [
  '',
  'UNO',
  'DOS',
  'TRES',
  'CUATRO',
  'CINCO',
  'SEIS',
  'SIETE',
  'OCHO',
  'NUEVE',
  'DIEZ',
  'ONCE',
  'DOCE',
  'TRECE',
  'CATORCE',
  'QUINCE',
  'DIECISEIS',
  'DIECISIETE',
  'DIECIOCHO',
  'DIECINUEVE',
  'VEINTE',
];

const DECENAS = [
  '',
  'DIEZ',
  'VEINTI',
  'TREINTA',
  'CUARENTA',
  'CINCUENTA',
  'SESENTA',
  'SETECIENTOS', // no usado
];

const DECENAS_EXACTAS = [
  '',
  'DIEZ',
  'VEINTE',
  'TREINTA',
  'CUARENTA',
  'CINCUENTA',
  'SESENTA',
  'SETENTA',
  'OCHENTA',
  'NOVENTA',
];

const CENTENAS = [
  '',
  'CIENTO',
  'DOSCIENTOS',
  'TRESCIENTOS',
  'CUATROCIENTOS',
  'QUINIENTOS',
  'SEISCIENTOS',
  'SETECIENTOS',
  'OCHOCIENTOS',
  'NOVECIENTOS',
];

function convertirMenorMil(n: number): string {
  if (n === 0) return '';
  if (n === 100) return 'CIEN';

  const c = Math.floor(n / 100);
  const resto = n % 100;
  const partes: string[] = [];

  if (c > 0) partes.push(CENTENAS[c]);

  if (resto > 0) {
    if (resto <= 20) {
      partes.push(UNIDADES[resto]);
    } else if (resto < 30) {
      partes.push(`VEINTI${UNIDADES[resto - 20]}`);
    } else {
      const d = Math.floor(resto / 10);
      const u = resto % 10;
      partes.push(u === 0 ? DECENAS_EXACTAS[d] : `${DECENAS_EXACTAS[d]} Y ${UNIDADES[u]}`);
    }
  }

  return partes.join(' ');
}

function convertirEntero(n: number): string {
  if (n === 0) return 'CERO';
  if (n >= 1_000_000) {
    const millones = Math.floor(n / 1_000_000);
    const resto = n % 1_000_000;
    const pref = millones === 1 ? 'UN MILLON' : `${convertirEntero(millones)} MILLONES`;
    return resto === 0 ? pref : `${pref} ${convertirEntero(resto)}`;
  }
  if (n >= 1000) {
    const miles = Math.floor(n / 1000);
    const resto = n % 1000;
    const pref = miles === 1 ? 'MIL' : `${convertirMenorMil(miles)} MIL`;
    return resto === 0 ? pref : `${pref} ${convertirMenorMil(resto)}`;
  }
  return convertirMenorMil(n);
}

/**
 * Genera el texto oficial para Leyenda 1000 SUNAT:
 * Ej: 138.50 -> "CIENTO TREINTA Y OCHO CON 50/100 SOLES"
 */
export function montoEnLetras(monto: number, moneda = 'PEN'): string {
  const valor = round2(Math.abs(monto));
  const entero = Math.floor(valor);
  const centimos = Math.round((valor - entero) * 100)
    .toString()
    .padStart(2, '0');
  const sufijo = moneda === 'USD' ? 'DOLARES AMERICANOS' : 'SOLES';
  return `${convertirEntero(entero)} CON ${centimos}/100 ${sufijo}`;
}

export function buildQrOfflinePreview(params: {
  ruc: string;
  tipoDoc: string;
  serie: string;
  correlativo: string;
  igv: number;
  total: number;
  fechaIso: string;
  clienteTipoDoc: string;
  clienteNumDoc: string;
  hashCpe?: string | null;
}): string {
  const fechaYmd = params.fechaIso.slice(0, 10);
  return [
    params.ruc,
    params.tipoDoc,
    params.serie,
    params.correlativo,
    params.igv.toFixed(2),
    params.total.toFixed(2),
    fechaYmd,
    params.clienteTipoDoc,
    params.clienteNumDoc,
    params.hashCpe ?? '',
    '',
  ].join('|');
}
