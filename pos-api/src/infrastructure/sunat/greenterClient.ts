import type { GreenterResponse } from '../../domain/types.js';

export interface GreenterClientConfig {
  baseUrl: string;
  internalToken: string;
  timeoutMs: number;
}

export interface GreenterClient {
  emitir(payload: Record<string, unknown>): Promise<GreenterResponse>;
  reenviarXml(payload: Record<string, unknown>): Promise<GreenterResponse>;
}

export class HttpGreenterClient implements GreenterClient {
  constructor(private readonly config: GreenterClientConfig) {}

  public async emitir(payload: Record<string, unknown>): Promise<GreenterResponse> {
    return this.post('/emitir', payload);
  }

  public async reenviarXml(payload: Record<string, unknown>): Promise<GreenterResponse> {
    return this.post('/reenviar-xml', payload);
  }

  private async post(endpoint: string, body: Record<string, unknown>): Promise<GreenterResponse> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.config.timeoutMs);

    try {
      const res = await fetch(`${this.config.baseUrl.replace(/\/$/, '')}${endpoint}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Internal-Token': this.config.internalToken,
        },
        body: JSON.stringify(body),
        signal: controller.signal,
      });

      const data = (await res.json()) as GreenterResponse;
      return data;
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Error de red hacia microservicio Greenter';
      return {
        ok: false,
        estado_sunat: 'EXCEPCION',
        nombre_archivo: String(body.nombre_archivo ?? ''),
        hash_cpe: '',
        qr_cadena: null,
        sunat: {
          codigo: 'GREENTER_UNREACHABLE',
          descripcion: 'No se pudo conectar con el microservicio Greenter.',
          notas: [],
        },
        archivos: {
          xml_base64: null,
          cdr_zip_base64: null,
        },
        error: {
          tipo: 'GREENTER_TRANSPORT_ERROR',
          reintentable: true,
          detalle: message,
        },
      };
    } finally {
      clearTimeout(timer);
    }
  }
}
