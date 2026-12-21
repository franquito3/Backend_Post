import crypto from 'node:crypto';
function base64UrlEncode(input) {
    return Buffer.from(input).toString('base64url');
}
function base64UrlDecode(input) {
    return Buffer.from(input, 'base64url').toString('utf8');
}
export class TokenService {
    secret;
    constructor(secret) {
        this.secret = secret;
    }
    sign(context, expiresInSeconds = 60 * 60 * 12) {
        const now = Math.floor(Date.now() / 1000);
        const header = base64UrlEncode(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
        const payload = base64UrlEncode(JSON.stringify({
            ...context,
            iat: now,
            exp: now + expiresInSeconds,
        }));
        const signature = crypto
            .createHmac('sha256', this.secret)
            .update(`${header}.${payload}`)
            .digest('base64url');
        return `${header}.${payload}.${signature}`;
    }
    verify(token) {
        const parts = token.split('.');
        if (parts.length !== 3)
            return null;
        const [header, payload, sig] = parts;
        const expectedSig = crypto
            .createHmac('sha256', this.secret)
            .update(`${header}.${payload}`)
            .digest('base64url');
        const sigBuf = Buffer.from(sig);
        const expBuf = Buffer.from(expectedSig);
        if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
            return null;
        }
        try {
            const parsed = JSON.parse(base64UrlDecode(payload));
            const now = Math.floor(Date.now() / 1000);
            if (!parsed.exp || parsed.exp < now)
                return null;
            if (!parsed.empresaId || !parsed.sucursalId || !parsed.usuarioId)
                return null;
            return {
                empresaId: parsed.empresaId,
                sucursalId: parsed.sucursalId,
                usuarioId: parsed.usuarioId,
                rol: parsed.rol,
            };
        }
        catch {
            return null;
        }
    }
}
