import type { FastifyInstance } from 'fastify';
import type { RouteDeps } from '../types.js';
import { registerAgentRoutes } from './agent.js';

/** Agent 域：对话流、线程消息、run trace 与标题生成。 */
export function registerAgentDomainRoutes(app: FastifyInstance, deps: RouteDeps): void {
  registerAgentRoutes(app, deps.agent);
}
