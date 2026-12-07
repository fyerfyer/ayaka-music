import { useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { api } from '../api';
import type { SubscriptionOverview, SubscriptionTargetKind } from '../api/types';

/** 订阅状态唯一事实源：Layout 常驻的 `['subscriptions']` 查询。 */
export function isSubscribedTarget(
  overview: SubscriptionOverview | undefined,
  platform: string,
  targetId: string,
): boolean {
  if (!overview || !platform || !targetId) return false;
  return [...overview.groups.flatMap((group) => group.targets), ...overview.standalone].some(
    (target) => target.platform === platform && target.target_id === targetId,
  );
}

/** 订阅写入后同时失效总览与更新流；所有订阅按钮/候选卡共享这份缓存。 */
export function invalidateSubscriptionQueries(qc: QueryClient): void {
  void qc.invalidateQueries({ queryKey: ['subscriptions'] });
  void qc.invalidateQueries({ queryKey: ['subscription-updates'] });
}

export interface AddSubscriptionDetails {
  kind: SubscriptionTargetKind;
  name: string;
  cover?: string;
  author?: string;
  description?: string;
  extra?: Record<string, unknown>;
}

/**
 * 频道订阅状态与写入：状态从服务端总览推导，写入后失效缓存。
 * `justSubscribed` 只用于缓存回填前的即时按钮态，刷新/重新挂载后仍以服务端为准。
 */
export function useSubscriptionStatus(platform: string, targetId: string) {
  const qc = useQueryClient();
  const overview = useQuery({
    queryKey: ['subscriptions'],
    queryFn: api.subscriptions,
    staleTime: 30_000,
  });
  const subscribed = useMemo(
    () => isSubscribedTarget(overview.data, platform, targetId),
    [overview.data, platform, targetId],
  );
  const [pending, setPending] = useState(false);
  const [justSubscribed, setJustSubscribed] = useState(false);

  // 同一组件复用到另一个频道时，不能沿用上一个频道的即时态。
  useEffect(() => {
    setJustSubscribed(false);
  }, [platform, targetId]);
  useEffect(() => {
    if (subscribed) setJustSubscribed(false);
  }, [subscribed]);

  const subscribe = useCallback(
    async (details: AddSubscriptionDetails): Promise<boolean> => {
      if (!platform || !targetId) return false;
      setPending(true);
      try {
        await api.addSubscription({ platform, targetId, ...details });
        setJustSubscribed(true);
        invalidateSubscriptionQueries(qc);
        return true;
      } finally {
        setPending(false);
      }
    },
    [platform, targetId, qc],
  );

  return {
    subscribed: subscribed || justSubscribed,
    /** 服务端总览是否已经有可用结果（用于候选卡首次渲染时避免状态闪烁）。 */
    checked: overview.isSuccess,
    pending,
    subscribe,
  };
}
