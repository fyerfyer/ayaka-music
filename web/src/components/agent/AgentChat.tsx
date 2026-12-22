import { createContext, memo, useCallback, useContext, useEffect, useState } from 'react';
import {
  ActionBarPrimitive,
  AttachmentPrimitive,
  BranchPickerPrimitive,
  ComposerPrimitive,
  MessagePrimitive,
  ThreadPrimitive,
  useAuiState,
  type Attachment,
} from '@assistant-ui/react';
import { useAISDKChat, useAISDKError } from '@assistant-ui/react-ai-sdk';
import { clearAgentStreamId } from '../../lib/agentStreamStorage';
import { ActionIcon, Group, Image, Loader, Text } from '@mantine/core';
import {
  IconActivity,
  IconArrowBackUp,
  IconArrowForwardUp,
  IconCheck,
  IconCopy,
  IconPencil,
  IconPhotoPlus,
  IconPlayerStop,
  IconRefresh,
  IconSend2,
  IconX,
} from '@tabler/icons-react';
import {
  AlternativeToolCard,
  AnalyzeTrackToolCard,
  ApprovalToolCard,
  ArtistSearchToolCard,
  ClarificationCard,
  DiscoverSubscriptionsToolCard,
  ExternalSearchToolCard,
  FallbackToolCard,
  LibraryToolCard,
  ListenbrainzSimilarToolCard,
  MusicBatchToolCard,
  MusicToolCard,
  RecommendationsCard,
  SeasonToolCard,
  SkillToolCard,
  SubscriptionCandidatesCard,
  SubscriptionsToolCard,
  TasteProfileToolCard,
  WebFetchToolCard,
  WebSearchBatchToolCard,
  WebSearchToolCard,
} from './ToolCallCard';
import { MarkdownText } from './MarkdownText';
import { RunTraceDrawer } from './RunTraceDrawer';
import { notifyError } from '../../lib/notify';
import { useAgentRunsStore } from '../../store/player';

/** 附件缩略图：pending 用 File 的 object URL，已发送消息用 image part 的 data URL。 */
function useAttachmentImage(attachment: Attachment): string | null {
  const [fileUrl, setFileUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!attachment.file) {
      setFileUrl(null);
      return;
    }
    const url = URL.createObjectURL(attachment.file);
    setFileUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [attachment.file]);
  const contentImage = attachment.content?.find((part) => part.type === 'image');
  return contentImage && 'image' in contentImage ? contentImage.image : fileUrl;
}

function ComposerAttachmentPreview({ attachment }: { attachment: Attachment }) {
  const src = useAttachmentImage(attachment);
  return (
    <AttachmentPrimitive.Root className="agent-attachment-chip">
      {src ? (
        <Image src={src} alt={attachment.name} w={54} h={54} fit="cover" radius="md" />
      ) : (
        <div className="agent-attachment-placeholder">
          <IconPhotoPlus size={18} />
        </div>
      )}
      <ActionIcon
        component={AttachmentPrimitive.Remove}
        size={18}
        radius="xl"
        variant="filled"
        color="dark"
        aria-label={`移除附件 ${attachment.name}`}
        className="agent-attachment-remove"
      >
        <IconX size={11} />
      </ActionIcon>
    </AttachmentPrimitive.Root>
  );
}

function MessageAttachmentPreview({ attachment }: { attachment: Attachment }) {
  const src = useAttachmentImage(attachment);
  if (!src) return null;
  return (
    <AttachmentPrimitive.Root className="agent-message-attachment">
      <Image src={src} alt={attachment.name} maw={220} radius="md" fit="contain" />
    </AttachmentPrimitive.Root>
  );
}

const TraceDrawerContext = createContext<(runId?: string) => void>(() => undefined);

/**
 * 对话区：assistant-ui headless primitives + Mantine 壳。
 * 线程/消息/审批状态全部由运行时持有；服务端在流结束时落最终 assistant，
 * 前端 ThreadHistoryAdapter 只做 user/审批/分支/删除的幂等写入。
 * 写工具审批卡直接渲染 tool part 的 approval 状态，respondToApproval 后运行时自动续跑。
 */
export function AgentChat() {
  const attachmentCount = useAuiState((state) => state.composer.attachments.length);
  const threadId = useAuiState((state) => state.threadListItem.remoteId);
  const [trace, setTrace] = useState<{ open: boolean; focusRunId?: string }>({ open: false });
  const openTrace = useCallback((runId?: string) => {
    setTrace({ open: true, ...(runId ? { focusRunId: runId } : {}) });
  }, []);
  return (
    <TraceDrawerContext.Provider value={openTrace}>
      <AgentErrorNotifier />
      <ThreadPrimitive.Root className="agent-thread">
        <ThreadPrimitive.Viewport className="agent-thread-viewport">
          <ThreadPrimitive.Messages
            components={{
              UserMessage: UserMessageView,
              AssistantMessage: AssistantMessageView,
            }}
          />
          <ThreadPrimitive.Empty>
            <Text size="sm" c="dimmed" ta="center" py="xl">
              描述你想找的音乐，比如「帮我找最近流行的术力口翻唱」。
              <br />
              也可以直接粘贴歌曲截图 / 封面 / 歌单截图；结果可以播放、加入队列或下载。
            </Text>
          </ThreadPrimitive.Empty>
          <ThreadPrimitive.If running>
            <div className="agent-working">
              <Loader size={13} />
              <WorkingLabel />
            </div>
          </ThreadPrimitive.If>
          <ThreadPrimitive.If running={false}>
            <ServerWorkingBadge />
          </ThreadPrimitive.If>
        </ThreadPrimitive.Viewport>
        <ComposerPrimitive.Root className="agent-composer">
          <ComposerPrimitive.AttachmentDropzone className="agent-composer-dropzone">
            {attachmentCount > 0 && (
              <div className="agent-composer-attachments">
                <ComposerPrimitive.Attachments>
                  {({ attachment }) => <ComposerAttachmentPreview attachment={attachment} />}
                </ComposerPrimitive.Attachments>
              </div>
            )}
            <div className="agent-composer-row">
              {attachmentCount < 4 && (
                <ComposerPrimitive.AddAttachment asChild multiple>
                  <ActionIcon radius="xl" size="lg" variant="subtle" aria-label="添加图片">
                    <IconPhotoPlus size={18} />
                  </ActionIcon>
                </ComposerPrimitive.AddAttachment>
              )}
              <ComposerPrimitive.Input
                autoFocus
                placeholder="想找什么音乐？可粘贴截图"
                aria-label="消息输入框"
                className="agent-composer-input"
              />
              <ThreadPrimitive.If running={false}>
                <ComposerPrimitive.Send asChild>
                  <ActionIcon radius="xl" size="lg" color="grape" aria-label="发送">
                    <IconSend2 size={17} />
                  </ActionIcon>
                </ComposerPrimitive.Send>
              </ThreadPrimitive.If>
              <ThreadPrimitive.If running>
                <StopButton />
              </ThreadPrimitive.If>
            </div>
          </ComposerPrimitive.AttachmentDropzone>
        </ComposerPrimitive.Root>
      </ThreadPrimitive.Root>
      {threadId ? (
        <RunTraceDrawer
          opened={trace.open}
          onClose={() => setTrace({ open: false })}
          threadId={threadId}
          {...(trace.focusRunId ? { focusRunId: trace.focusRunId } : {})}
        />
      ) : null}
    </TraceDrawerContext.Provider>
  );
}

function StopButton() {
  const threadId = useAuiState((s) => s.threadListItem.remoteId);
  const streamKey = useAuiState((s) => s.threadListItem.remoteId ?? s.threadListItem.id);
  const runId = useAgentRunsStore((s) => (threadId ? s.running[threadId]?.runId : undefined));
  return (
    <ComposerPrimitive.Cancel asChild>
      <ActionIcon
        radius="xl"
        size="lg"
        variant="light"
        color="red"
        aria-label="停止"
        onClick={() => {
          // 可续传设计下断连不会停服务端 run：显式通知中止。
          // runId 是必需防护：迟到的 abort 不能杀掉用户随后启动的新 run。
          if (!threadId) return;
          void fetch('/api/agent/chat/abort', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ threadId, ...(runId ? { runId } : {}) }),
          }).catch(() => undefined);
          // 中止后不会收到 finish 事件；清掉 stream id，避免刷新/切回时重放已中止的回答。
          clearAgentStreamId(streamKey);
        }}
      >
        <IconPlayerStop size={17} />
      </ActionIcon>
    </ComposerPrimitive.Cancel>
  );
}

/** 流式出错的统一上屏（项目约定：fire-and-forget 错误走红色通知）。 */
function AgentErrorNotifier() {
  const error = useAISDKError();
  const chat = useAISDKChat();
  useEffect(() => {
    if (error) {
      notifyError('Agent 运行失败', error);
      chat?.clearError?.();
    }
  }, [error, chat]);
  return null;
}

/** 模型思考阶段没有可渲染 chunk 时，用秒数明确告诉用户"还在跑"，避免误判为卡死。 */
function WorkingLabel() {
  const threadId = useAuiState((s) => s.threadListItem.remoteId);
  const startedAt = useAgentRunsStore((s) => (threadId ? s.running[threadId]?.startedAt : undefined));
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!startedAt) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1_000);
    return () => window.clearInterval(timer);
  }, [startedAt]);
  const seconds = startedAt ? Math.max(0, Math.floor((now - startedAt) / 1_000)) : 0;
  return (
    <Text size="xs" c="dimmed">
      Agent 正在工作{seconds > 0 ? ` · 模型思考/工具执行 ${seconds}s` : '…'}
    </Text>
  );
}

/** 服务端该线程有运行中的轮次时显示"正在工作"（切回场景下流式指示器已随重建丢失）。 */
function ServerWorkingBadge() {
  const threadId = useAuiState((s) => s.threadListItem.remoteId);
  const running = useAgentRunsStore((s) => Boolean(threadId && s.running[threadId]));
  if (!running) return null;
  return (
    <div className="agent-working">
      <Loader size={13} />
      <WorkingLabel />
    </div>
  );
}

/** 消息 metadata 里的 runId → 打开会话级 trace，并定位到该 run。 */
function TraceButton() {
  const runId = useAuiState((s) => {
    const custom = s.message.metadata.custom as { runId?: string } | undefined;
    return custom?.runId;
  });
  const openTrace = useContext(TraceDrawerContext);
  if (!runId) return null;
  return (
    <ActionIcon
      size="xs"
      variant="subtle"
      aria-label="运行详情"
      onClick={() => openTrace(runId)}
    >
      <IconActivity size={12} />
    </ActionIcon>
  );
}

// memo 化：运行时状态变化触发 Thread 重渲染时，已完成消息不再重复渲染。
const UserMessageView = memo(function UserMessageView() {
  const isEditing = useAuiState((s) => s.message.composer.isEditing);
  if (isEditing) {
    return (
      <div className="agent-msg-row user">
        <div className="agent-msg-bubble user">
          <ComposerPrimitive.Root>
            <ComposerPrimitive.Input rows={3} autoFocus className="agent-composer-input" />
            <Group justify="flex-end" gap="xs" mt={4}>
              <ComposerPrimitive.Cancel asChild>
                <ActionIcon size="sm" variant="subtle" aria-label="取消编辑">
                  <IconX size={14} />
                </ActionIcon>
              </ComposerPrimitive.Cancel>
              <ComposerPrimitive.Send asChild>
                <ActionIcon size="sm" color="grape" aria-label="保存并重新生成">
                  <IconCheck size={14} />
                </ActionIcon>
              </ComposerPrimitive.Send>
            </Group>
          </ComposerPrimitive.Root>
        </div>
      </div>
    );
  }
  return (
    <div className="agent-msg-row user">
      <div className="agent-msg-stack user">
        <MessagePrimitive.Attachments>
          {({ attachment }) => <MessageAttachmentPreview attachment={attachment} />}
        </MessagePrimitive.Attachments>
        <div className="agent-msg-bubble user">
          <MessagePrimitive.Content />
        </div>
        <Group gap={2} justify="flex-end" className="agent-msg-actions">
          <ActionBarPrimitive.Root>
            <ActionBarPrimitive.Copy asChild>
              <ActionIcon size="sm" variant="subtle" aria-label="复制">
                <IconCopy size={14} />
              </ActionIcon>
            </ActionBarPrimitive.Copy>
            <ActionBarPrimitive.Edit asChild>
              <ActionIcon size="sm" variant="subtle" aria-label="编辑">
                <IconPencil size={14} />
              </ActionIcon>
            </ActionBarPrimitive.Edit>
          </ActionBarPrimitive.Root>
        </Group>
      </div>
    </div>
  );
});

const AssistantMessageView = memo(function AssistantMessageView() {
  return (
    <div className="agent-msg-row assistant">
      <div className="agent-msg-stack assistant">
        <div className="agent-msg-bubble assistant">
          <MessagePrimitive.Content
            components={{
              Text: MarkdownText,
              tools: {
                by_name: {
                  search_music: MusicToolCard,
                  search_music_batch: MusicBatchToolCard,
                  search_artists: ArtistSearchToolCard,
                  get_artist_works: MusicToolCard,
                  analyze_track: AnalyzeTrackToolCard,
                  collect_tracks: MusicToolCard,
                  library: LibraryToolCard,
                  taste_profile: TasteProfileToolCard,
                  import_url: MusicToolCard,
                  load_skill: SkillToolCard,
                  web_search: WebSearchToolCard,
                  web_search_batch: WebSearchBatchToolCard,
                  web_fetch: WebFetchToolCard,
                  listenbrainz_similar: ListenbrainzSimilarToolCard,
                  external_search: ExternalSearchToolCard,
                  discover_anime_season: SeasonToolCard,
                  find_playable_alternative: AlternativeToolCard,
                  present_recommendations: RecommendationsCard,
                  request_clarification: ClarificationCard,
                  discover_subscriptions: DiscoverSubscriptionsToolCard,
                  subscriptions: SubscriptionsToolCard,
                  manage_subscription: ApprovalToolCard,
                  present_subscription_candidates: SubscriptionCandidatesCard,
                  create_playlist: ApprovalToolCard,
                  add_to_playlist: ApprovalToolCard,
                  enqueue: ApprovalToolCard,
                  play_next: ApprovalToolCard,
                  play_now: ApprovalToolCard,
                  download_tracks: ApprovalToolCard,
                },
                Fallback: FallbackToolCard,
              },
            }}
          />
        </div>
        <Group gap={2} className="agent-msg-actions">
          <ActionBarPrimitive.Root>
            <ActionBarPrimitive.Copy asChild>
              <ActionIcon size="sm" variant="subtle" aria-label="复制">
                <IconCopy size={14} />
              </ActionIcon>
            </ActionBarPrimitive.Copy>
            <ActionBarPrimitive.Reload asChild>
              <ActionIcon size="sm" variant="subtle" aria-label="重新生成">
                <IconRefresh size={14} />
              </ActionIcon>
            </ActionBarPrimitive.Reload>
            <BranchPickerPrimitive.Root>
              <BranchPickerPrimitive.Previous asChild>
                <ActionIcon size="sm" variant="subtle" aria-label="上一个分支">
                  <IconArrowBackUp size={14} />
                </ActionIcon>
              </BranchPickerPrimitive.Previous>
              <BranchPickerPrimitive.Number /> / <BranchPickerPrimitive.Count />
              <BranchPickerPrimitive.Next asChild>
                <ActionIcon size="sm" variant="subtle" aria-label="下一个分支">
                  <IconArrowForwardUp size={14} />
                </ActionIcon>
              </BranchPickerPrimitive.Next>
            </BranchPickerPrimitive.Root>
            <TraceButton />
          </ActionBarPrimitive.Root>
        </Group>
      </div>
    </div>
  );
});
