import { useEffect, useMemo, useState } from 'react';
import {
  Alert,
  Badge,
  Box,
  Code,
  Collapse,
  Drawer,
  Group,
  Loader,
  Paper,
  SimpleGrid,
  Stack,
  Text,
  UnstyledButton,
} from '@mantine/core';
import {
  IconAlertTriangle,
  IconChevronDown,
  IconChevronRight,
  IconClock,
  IconCpu,
  IconDatabase,
  IconFold,
  IconTool,
} from '@tabler/icons-react';
import { useQuery } from '@tanstack/react-query';
import {
  agentApi,
  type AgentCompactionDetail,
  type AgentRun,
  type AgentRunStatus,
  type AgentStep,
} from '../../api/agent';
import { ApiError } from '../../api/client';
import { notifyError } from '../../lib/notify';

const STATUS_COLOR: Record<AgentRunStatus, string> = {
  running: 'blue',
  waiting_approval: 'yellow',
  completed: 'green',
  incomplete: 'orange',
  aborted: 'gray',
  failed: 'red',
};

function statusLabel(status: AgentRunStatus): string {
  switch (status) {
    case 'running':
      return '运行中';
    case 'waiting_approval':
      return '等待审批';
    case 'completed':
      return '已完成';
    case 'incomplete':
      return '未完成';
    case 'aborted':
      return '已中止';
    case 'failed':
      return '失败';
  }
}

function formatLatency(ms: number | null): string {
  if (ms === null) return '-';
  const rounded = Math.max(0, Math.round(ms));
  if (rounded >= 1_000) return `${(rounded / 1_000).toFixed(1)}s`;
  return `${rounded}ms`;
}

function formatCompactTokens(value: number): string {
  if (value >= 1_000_000) {
    return `${Number((value / 1_000_000).toFixed(1))}M`;
  }
  if (value >= 1_000) {
    return `${Number((value / 1_000).toFixed(1))}k`;
  }
  return String(value);
}

function formatBytes(bytes: number): string {
  if (bytes < 1_024) return `${bytes} B`;
  if (bytes < 1_048_576) {
    const kb = bytes / 1_024;
    return `${kb >= 100 ? Math.round(kb) : kb.toFixed(1)} KB`;
  }
  return `${(bytes / 1_048_576).toFixed(2)} MB`;
}

function cachePercent(input: number | null | undefined, cache: number | null | undefined): string | null {
  if (typeof input !== 'number' || input <= 0) return null;
  const cacheRead = typeof cache === 'number' ? cache : 0;
  const pct = (cacheRead / input) * 100;
  return `${pct.toFixed(1).replace(/\.0$/, '')}%`;
}

function parseCompactionDetail(detailJson: string | null): AgentCompactionDetail | null {
  if (!detailJson) return null;
  try {
    const parsed: unknown = JSON.parse(detailJson);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    if (typeof (parsed as Record<string, unknown>).stage !== 'string') return null;
    return parsed as AgentCompactionDetail;
  } catch {
    return null;
  }
}

function compactionSummary(detail: AgentCompactionDetail): string {
  const before =
    typeof detail.lastInputTokens === 'number' ? ` · before ${detail.lastInputTokens}` : '';
  if (detail.stage === 'trim-tools') {
    return `trim-tools · 压缩 ${detail.compressedToolResults ?? 0} 个旧结果${before}`;
  }
  if (detail.stage === 'drop-exchanges') {
    return `drop-exchanges · 丢弃 ${detail.droppedMessages ?? 0} 条消息${before}`;
  }
  return `${detail.stage}${before}`;
}

function resolveRunCounts(run: AgentRun, steps: AgentStep[]) {
  const countByType = (type: AgentStep['type']) =>
    steps.filter((step) => step.type === type).length;
  const stepTotal = steps.length || run.step_count || 0;
  return {
    modelCalls: run.model_calls ?? (steps.length > 0 ? countByType('model') : stepTotal),
    toolCalls: run.tool_calls ?? countByType('tool'),
    compactions: run.compaction_count ?? countByType('compaction'),
    steps: stepTotal,
  };
}

function runTokenSummary(run: AgentRun): string {
  const parts: string[] = [];
  if (run.input_tokens != null) parts.push(`累计 input ${run.input_tokens}`);
  if (run.last_input_tokens != null) parts.push(`峰值/末次 input ${run.last_input_tokens}`);
  if (run.output_tokens != null) parts.push(`output ${run.output_tokens}`);
  if (run.cache_read_tokens != null) {
    const pct = cachePercent(run.input_tokens, run.cache_read_tokens);
    parts.push(`cache 命中 ${run.cache_read_tokens}${pct ? ` (${pct})` : ''}`);
  }
  if (parts.length === 0) {
    return `${(run.input_tokens ?? 0) + (run.output_tokens ?? 0)} tok`;
  }
  return parts.join(' · ');
}

function parseSqliteTime(value: string | null): number | null {
  if (!value || value.length < 19) return null;
  const date = new Date(`${value.slice(0, 19).replace(' ', 'T')}Z`);
  return Number.isNaN(date.getTime()) ? null : date.getTime();
}

function formatRunTime(value: string): string {
  const ts = parseSqliteTime(value);
  if (ts === null) return value.slice(5, 19);
  return new Date(ts).toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
}

function runDuration(run: { started_at: string; finished_at: string | null }): string {
  const start = parseSqliteTime(run.started_at);
  const end = parseSqliteTime(run.finished_at);
  if (start === null) return '-';
  const ms = Math.max(0, (end ?? Date.now()) - start);
  if (ms < 1_000) return `${ms}ms`;
  if (ms < 60_000) return `${(ms / 1_000).toFixed(1)}s`;
  return `${Math.floor(ms / 60_000)}m ${Math.round((ms % 60_000) / 1_000)}s`;
}

function stepDetail(step: AgentStep): string | null {
  if (!step.detail) return null;
  try {
    return JSON.stringify(JSON.parse(step.detail), null, 2);
  } catch {
    return step.detail;
  }
}

function StepIcon({ type }: { type: AgentStep['type'] }) {
  if (type === 'model') return <IconCpu size={15} />;
  if (type === 'compaction') return <IconFold size={15} />;
  return <IconTool size={15} />;
}

function stepTypeMeta(type: AgentStep['type']): { label: string; color: string } {
  if (type === 'model') return { label: '模型', color: 'grape' };
  if (type === 'compaction') return { label: '上下文压缩', color: 'gray' };
  return { label: '工具', color: 'teal' };
}

function StepRow({ step }: { step: AgentStep }) {
  const [expanded, setExpanded] = useState(false);
  const detail = stepDetail(step);
  const typeMeta = stepTypeMeta(step.type);
  const compactionDetail = step.type === 'compaction' ? parseCompactionDetail(step.detail) : null;
  const hasModelTokens =
    step.input_tokens != null ||
    step.output_tokens != null ||
    step.cache_read_tokens != null ||
    step.reasoning_tokens != null;
  const stepCachePct = cachePercent(step.input_tokens, step.cache_read_tokens);
  return (
    <div className="agent-trace-step-row">
      <div
        className={`agent-trace-step-icon ${step.type}`}
        style={step.type === 'compaction' ? { color: 'var(--mantine-color-gray-6)' } : undefined}
      >
        <StepIcon type={step.type} />
      </div>
      <Paper className="agent-trace-step-card" radius="lg" withBorder>
        <Group justify="space-between" wrap="nowrap" gap="xs">
          <Group gap={8} wrap="nowrap" style={{ minWidth: 0 }}>
            <Text size="sm" fw={600} truncate>
              {step.name}
            </Text>
            <Badge size="xs" variant="soft" color={typeMeta.color}>
              {typeMeta.label}
            </Badge>
          </Group>
          <Group gap={6} wrap="nowrap">
            <Text size="xs" c="dimmed">
              {formatLatency(step.latency_ms)}
            </Text>
            <Badge size="xs" variant="light" color={step.status === 'ok' ? 'green' : 'red'}>
              {step.status}
            </Badge>
          </Group>
        </Group>
        <Group gap="md" mt={4}>
          <Text size="xs" c="dimmed">
            step #{step.step_index}
          </Text>
          {hasModelTokens && (
            <Text size="xs" c="dimmed">
              tokens in {step.input_tokens ?? 0} / out {step.output_tokens ?? 0}
              {step.cache_read_tokens != null
                ? ` · cache ${step.cache_read_tokens}${stepCachePct ? ` (${stepCachePct})` : ''}`
                : ''}
              {step.reasoning_tokens != null ? ` · reasoning ${step.reasoning_tokens}` : ''}
            </Text>
          )}
          {step.type === 'tool' && step.model_output_bytes != null && (
            <Text size="xs" c="dimmed">
              模型输出 {formatBytes(step.model_output_bytes)}
            </Text>
          )}
          {compactionDetail && (
            <Text size="xs" c="dimmed">
              {compactionSummary(compactionDetail)}
            </Text>
          )}
          {detail && (
            <UnstyledButton onClick={() => setExpanded((value) => !value)}>
              <Group gap={2}>
                {expanded ? <IconChevronDown size={12} /> : <IconChevronRight size={12} />}
                <Text size="xs" c="dimmed">
                  详情
                </Text>
              </Group>
            </UnstyledButton>
          )}
        </Group>
        {step.error && (
          <Group gap={4} mt={4} wrap="nowrap" align="flex-start">
            <IconAlertTriangle size={13} color="var(--mantine-color-red-6)" />
            <Text size="xs" c="red">
              {step.error}
            </Text>
          </Group>
        )}
        {detail && (
          <Collapse in={expanded}>
            <Box mt={6} className="agent-trace-detail">
              <Code block fz="xs">
                {detail.length > 2_000 ? `${detail.slice(0, 2_000)}…` : detail}
              </Code>
            </Box>
          </Collapse>
        )}
      </Paper>
    </div>
  );
}

/**
 * 会话级 run trace：把同一段对话的所有 run 合并成一个时间线。
 * 从消息操作栏打开时 focusRunId 只负责定位/高亮，不隔离其他 run。
 */
export function RunTraceDrawer({
  opened,
  onClose,
  threadId,
  focusRunId,
}: {
  opened: boolean;
  onClose: () => void;
  threadId: string;
  focusRunId?: string;
}) {
  const trace = useQuery({
    queryKey: ['agentThreadTrace', threadId],
    queryFn: () => agentApi.threadTrace(threadId),
    enabled: opened,
    staleTime: 5_000,
  });

  const runs = useMemo(() => [...(trace.data?.runs ?? [])].reverse(), [trace.data]);
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());

  useEffect(() => {
    if (!runs.length) return;
    setExpanded((prev) => {
      if (prev.size > 0) return prev;
      const focus = focusRunId && runs.some((entry) => entry.run.id === focusRunId)
        ? focusRunId
        : runs.at(-1)?.run.id;
      return focus ? new Set([focus]) : prev;
    });
  }, [focusRunId, runs]);

  useEffect(() => {
    if (focusRunId) setExpanded((prev) => new Set(prev).add(focusRunId));
  }, [focusRunId]);

  useEffect(() => {
    if (!opened || !focusRunId || !trace.data) return;
    const frame = requestAnimationFrame(() => {
      document.getElementById(`agent-trace-run-${focusRunId}`)?.scrollIntoView({
        block: 'start',
        behavior: 'smooth',
      });
    });
    return () => cancelAnimationFrame(frame);
  }, [focusRunId, opened, trace.data]);

  useEffect(() => {
    if (trace.error && !(trace.error instanceof ApiError && trace.error.status === 404)) {
      notifyError('会话运行详情加载失败', trace.error);
    }
  }, [trace.error]);

  const summary = useMemo(() => {
    const all = trace.data?.runs ?? [];
    let modelCalls = 0;
    let toolCalls = 0;
    let compactions = 0;
    let inputTokens = 0;
    let outputTokens = 0;
    let cacheTokens = 0;
    let cacheRecorded = false;
    for (const entry of all) {
      const counts = resolveRunCounts(entry.run, entry.steps);
      modelCalls += counts.modelCalls;
      toolCalls += counts.toolCalls;
      compactions += counts.compactions;
      inputTokens += entry.run.input_tokens ?? 0;
      outputTokens += entry.run.output_tokens ?? 0;
      if (entry.run.cache_read_tokens != null) {
        cacheRecorded = true;
        cacheTokens += entry.run.cache_read_tokens;
      }
    }
    return {
      runs: all.length,
      modelCalls,
      toolCalls,
      compactions,
      inputTokens,
      outputTokens,
      cacheTokens,
      cacheRecorded,
      cachePercent: cacheRecorded ? cachePercent(inputTokens, cacheTokens) : null,
      totalTokens: inputTokens + outputTokens,
      completed: all.filter((entry) => entry.run.status === 'completed').length,
      incomplete: all.filter((entry) => entry.run.status === 'incomplete').length,
      aborted: all.filter((entry) => entry.run.status === 'aborted').length,
      failed: all.filter((entry) => entry.run.status === 'failed').length,
    };
  }, [trace.data]);

  const toggleRun = (runId: string) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(runId)) next.delete(runId);
      else next.add(runId);
      return next;
    });
  };

  return (
    <Drawer
      opened={opened}
      onClose={onClose}
      title="Agent 会话运行详情"
      position="right"
      size="xl"
      classNames={{ content: 'agent-trace-drawer', header: 'agent-trace-drawer-header' }}
    >
      <Stack gap="lg">
        <Paper className="agent-trace-metric" radius="lg" withBorder p="sm">
          <Group justify="space-between" mb="xs">
            <Text size="xs" fw={700} c="dimmed" tt="uppercase">
              整段会话
            </Text>
            <Badge size="sm" variant="light" color="gray" radius="xl">
              {summary.runs} runs · {summary.modelCalls} 模型调用 · {summary.toolCalls} 工具调用 ·{' '}
              {summary.compactions} 压缩
            </Badge>
          </Group>
          <SimpleGrid cols={3} spacing="sm">
            <Box>
              <Group gap={6} mb={4}>
                <IconDatabase size={13} />
                <Text size="xs" c="dimmed">
                  token 用量
                </Text>
              </Group>
              {summary.runs === 0 ? (
                <Text fw={700} fz="lg">
                  -
                </Text>
              ) : (
                <>
                  <Text size="sm" fw={600} style={{ lineHeight: 1.4 }}>
                    累计 input {summary.inputTokens} / output {summary.outputTokens}
                    {summary.cacheRecorded
                      ? ` / cache 命中 ${summary.cacheTokens}${
                          summary.cachePercent ? ` (${summary.cachePercent})` : ''
                        }`
                      : ' / cache 未记录（旧 run）'}
                  </Text>
                  <Text size="xs" c="dimmed" mt={2}>
                    总 token {summary.totalTokens}
                  </Text>
                </>
              )}
            </Box>
            <Box>
              <Group gap={6} mb={4}>
                <IconCpu size={13} />
                <Text size="xs" c="dimmed">
                  已完成 / 未完成 / 中止 / 失败
                </Text>
              </Group>
              <Text fw={700} fz="lg">
                {summary.completed} / {summary.incomplete} / {summary.aborted} / {summary.failed}
              </Text>
            </Box>
            <Box>
              <Group gap={6} mb={4}>
                <IconClock size={13} />
                <Text size="xs" c="dimmed">
                  时间范围
                </Text>
              </Group>
              <Text size="sm" fw={600}>
                {runs[0] ? formatRunTime(runs[0].run.started_at) : '-'}
                {runs.length > 1 ? ` → ${formatRunTime(runs.at(-1)!.run.started_at)}` : ''}
              </Text>
            </Box>
          </SimpleGrid>
        </Paper>

        {trace.isLoading && !trace.data ? (
          <Group justify="center" py="md">
            <Loader size="sm" />
          </Group>
        ) : null}

        {trace.error instanceof ApiError && trace.error.status === 404 ? (
          <Text size="xs" c="dimmed">
            该会话还没有 trace 记录（可能来自旧版本或服务重启前）。
          </Text>
        ) : null}

        {!trace.isLoading && runs.length === 0 ? (
          <Text size="xs" c="dimmed">
            本线程还没有 run trace（从 run trace 上线后开始记录）。
          </Text>
        ) : null}

        <div className="agent-trace-steps">
          {runs.map((entry, index) => {
            const { run, steps } = entry;
            const isOpen = expanded.has(run.id);
            const counts = resolveRunCounts(run, steps);
            const budgetParts = [
              run.context_budget_tokens != null
                ? `budget ${formatCompactTokens(run.context_budget_tokens)}`
                : '',
              run.context_window_tokens != null
                ? `window ${formatCompactTokens(run.context_window_tokens)}`
                : '',
            ].filter(Boolean);
            return (
              <div
                key={run.id}
                id={`agent-trace-run-${run.id}`}
                className={`agent-trace-run-section${run.id === focusRunId ? ' focused' : ''}`}
              >
                <UnstyledButton
                  className="agent-trace-run-header"
                  onClick={() => toggleRun(run.id)}
                  aria-expanded={isOpen}
                >
                  <Group justify="space-between" wrap="nowrap">
                    <Group gap={8} wrap="nowrap" style={{ minWidth: 0 }}>
                      {isOpen ? <IconChevronDown size={15} /> : <IconChevronRight size={15} />}
                      <Text size="sm" fw={700}>
                        第 {index + 1} 轮
                      </Text>
                      <span className={`agent-trace-dot ${run.status}`} />
                      <Text size="xs" c="dimmed">
                        {formatRunTime(run.started_at)}
                      </Text>
                    </Group>
                    <Group gap={6} wrap="nowrap">
                      <Badge size="xs" variant="light" color={STATUS_COLOR[run.status]}>
                        {statusLabel(run.status)}
                      </Badge>
                      <Text size="xs" c="dimmed">
                        {counts.modelCalls} 模型 · {counts.toolCalls} 工具 · {counts.compactions} 压缩 ·{' '}
                        {runDuration(run)}
                      </Text>
                    </Group>
                  </Group>
                </UnstyledButton>
                <Group gap={6} wrap="wrap" px={28} pb={6}>
                  <Badge size="xs" variant="light" color="gray" radius="xl">
                    {run.model ?? '未知模型'}
                  </Badge>
                  <Badge size="xs" variant="light" color="gray" radius="xl">
                    prompt {run.prompt_version ?? '-'}
                  </Badge>
                  <Badge size="xs" variant="light" color="gray" radius="xl">
                    tools {run.toolset_hash ?? '-'}
                  </Badge>
                  {budgetParts.length > 0 && (
                    <Badge
                      size="xs"
                      variant="light"
                      color="blue"
                      radius="xl"
                      title={run.context_budget_source ?? undefined}
                    >
                      {budgetParts.join(' · ')}
                    </Badge>
                  )}
                  <Text size="xs" c="dimmed">
                    {runTokenSummary(run)}
                  </Text>
                </Group>
                <Collapse in={isOpen}>
                  {run.error && (
                    <Alert color="red" radius="lg" mb="xs" icon={<IconAlertTriangle size={16} />}>
                      <Text size="xs">{run.error}</Text>
                    </Alert>
                  )}
                  <div className="agent-trace-steps">
                    {steps.map((step) => (
                      <StepRow key={step.id} step={step} />
                    ))}
                  </div>
                  {steps.length === 0 && (
                    <Text size="xs" c="dimmed" px={28} pb="sm">
                      这一轮还没有 step 记录。
                    </Text>
                  )}
                </Collapse>
              </div>
            );
          })}
        </div>
      </Stack>
    </Drawer>
  );
}
