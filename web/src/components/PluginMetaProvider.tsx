import { createContext, useContext, useMemo, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from '../api';
import type { PluginInfo } from '../api/types';

const PluginMetaContext = createContext<Record<string, PluginInfo>>({});

/** 插件能力元数据（订阅目标类型等）只拉一次，避免每个曲目行各起一个 observer。 */
export function PluginMetaProvider({ children }: { children: ReactNode }) {
  const plugins = useQuery({
    queryKey: ['plugins'],
    queryFn: api.plugins,
    staleTime: 60_000,
  });
  const byPlatform = useMemo(() => {
    const map: Record<string, PluginInfo> = {};
    for (const plugin of plugins.data?.plugins ?? []) map[plugin.platform] = plugin;
    return map;
  }, [plugins.data]);
  return <PluginMetaContext.Provider value={byPlatform}>{children}</PluginMetaContext.Provider>;
}

export function usePluginMeta(): Record<string, PluginInfo> {
  return useContext(PluginMetaContext);
}
