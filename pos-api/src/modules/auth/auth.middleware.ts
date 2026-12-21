import type { FastifyReply, FastifyRequest } from 'fastify';
import type { TokenService } from '../../infrastructure/security/token.js';
import type { TenantContext } from '../../domain/types.js';

declare module 'fastify' {
  interface FastifyRequest {
    tenant: TenantContext;
  }
}

export function createAuthPreHandler(tokenService: TokenService) {
  return async function requireAuth(request: FastifyRequest, reply: FastifyReply): Promise<void> {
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
