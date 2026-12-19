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
  IconTool,
} from '@tabler/icons-react';
import { useQuery } from '@tanstack/react-query';
import { agentApi, type AgentRunStatus, type AgentStep } from '../../api/agent';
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
  return type === 'model' ? <IconCpu size={15} /> : <IconTool size={15} />;
}

function StepRow({ step }: { step: AgentStep }) {
  const [expanded, setExpanded] = useState(false);
  const detail = stepDetail(step);
  return (
    <div className="agent-trace-step-row">
      <div className={`agent-trace-step-icon ${step.type}`}>
        <StepIcon type={step.type} />
      </div>
      <Paper className="agent-trace-step-card" radius="lg" withBorder>
        <Group justify="space-between" wrap="nowrap" gap="xs">
          <Group gap={8} wrap="nowrap" style={{ minWidth: 0 }}>
            <Text size="sm" fw={600} truncate>
              {step.name}
            </Text>
            <Badge size="xs" variant="soft" color={step.type === 'model' ? 'grape' : 'teal'}>
              {step.type === 'model' ? '模型' : '工具'}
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
          {(step.input_tokens !== null || step.output_tokens !== null) && (
            <Text size="xs" c="dimmed">
              tokens {step.input_tokens ?? 0} / {step.output_tokens ?? 0}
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
    return {
      runs: all.length,
      steps: all.reduce((sum, entry) => sum + entry.steps.length, 0),
      tokens: all.reduce(
        (sum, entry) => sum + (entry.run.input_tokens ?? 0) + (entry.run.output_tokens ?? 0),
        0,
      ),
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
              {summary.runs} runs · {summary.steps} steps
            </Badge>
          </Group>
          <SimpleGrid cols={3} spacing="sm">
            <Box>
              <Group gap={6} mb={4}>
                <IconDatabase size={13} />
                <Text size="xs" c="dimmed">
                  总 token
                </Text>
              </Group>
              <Text fw={700} fz="lg">
                {summary.tokens || '-'}
              </Text>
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
                        {steps.length} steps · {runDuration(run)}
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
                  <Text size="xs" c="dimmed">
                    {(run.input_tokens ?? 0) + (run.output_tokens ?? 0)} tok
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
