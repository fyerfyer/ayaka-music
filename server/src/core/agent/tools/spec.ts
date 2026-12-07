/**
 * 工具契约由 `@ayaka-music-pipe/agent-kit` 提供（框架无关，不依赖 AI SDK）。
 * 这里保留稳定入口，工具文件继续从 `./spec.js` 引用。
 */
export {
  TOOL_ID_PATTERN,
  assertToolId,
  createTool,
  toolModelOutput,
  toolSummary,
  toolsetHash,
  truncateUtf8,
  wrapUntrustedToolOutput,
  type CreateToolConfig,
  type ToolApproval,
  type ToolApprovalContext,
  type ToolExecutionOptions,
  type ToolModelOutput,
  type ToolSpec,
} from '@ayaka-music-pipe/agent-kit';
