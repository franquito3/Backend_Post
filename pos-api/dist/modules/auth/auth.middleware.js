export function createAuthPreHandler(tokenService) {
    return async function requireAuth(request, reply) {
        const header = request.headers.authorization;
        if (!header || !header.startsWith('Bearer ')) {
            await reply.code(401).send({ ok: false, error: 'Token de autenticacion requerido.' });
            return;
        }
        const token = header.slice('Bearer '.length).trim();
        const tenant = tokenService.verify(token);
        if (!tenant) {
            await reply.code(401).send({ ok: false, error: 'Token invalido o expirado.' });
            return;
        }
        request.tenant = tenant;
    };
}
