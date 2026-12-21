export class HttpGreenterClient {
    config;
    constructor(config) {
        this.config = config;
    }
    async emitir(payload) {
        return this.post('/emitir', payload);
    }
    async reenviarXml(payload) {
        return this.post('/reenviar-xml', payload);
    }
    async post(endpoint, body) {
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
            const data = (await res.json());
            return data;
        }
        catch (err) {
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
        }
        finally {
            clearTimeout(timer);
        }
    }
}
