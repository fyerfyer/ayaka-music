import { ZodError } from 'zod';
import type { FastifyInstance } from 'fastify';

interface ErrorWithStatusCode {
  statusCode?: number;
  code?: string;
  message: string;
}

/** 统一错误响应：{ error: { code, message } }；校验错误附 details。 */
export function registerErrorHandler(app: FastifyInstance): void {
  app.setErrorHandler((err: unknown, req, reply) => {
    if (err instanceof ZodError) {
      return reply.code(400).send({
        error: { code: 'BAD_REQUEST', message: '请求参数不合法', details: err.issues },
      });
    }
    const e = err as ErrorWithStatusCode;
    const statusCode =
      typeof e.statusCode === 'number' && e.statusCode >= 400 ? e.statusCode : 500;
    if (statusCode >= 500) req.log.error(err);
    const code = e.code ?? (statusCode === 502 ? 'UPSTREAM_ERROR' : statusCode >= 500 ? 'INTERNAL' : 'REQUEST_ERROR');
    return reply.code(statusCode).send({ error: { code, message: e.message } });
  });
  app.setNotFoundHandler((_req, reply) => {
    reply.code(404).send({ error: { code: 'NOT_FOUND', message: '接口不存在' } });
  });
}
