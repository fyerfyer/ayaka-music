import { ActionIcon, Tooltip } from '@mantine/core';
import { IconLeaf, IconSparkles } from '@tabler/icons-react';
import { setUiEffects, useUiEffects } from '../lib/uiEffects';

/** 低功耗/高画质外观切换；低功耗为默认值。 */
export function EffectsToggle() {
  const mode = useUiEffects();
  const low = mode === 'low';
  const label = low ? '低功耗外观' : '高画质外观';

  return (
    <Tooltip label={label} withArrow>
      <ActionIcon
        variant="subtle"
        radius="xl"
        color={low ? 'teal' : 'grape'}
        className="sidebar-effects-toggle"
        aria-label={`${label}，点击切换为${low ? '高画质' : '低功耗'}`}
        aria-pressed={low}
        title={label}
        onClick={() => setUiEffects(low ? 'high' : 'low')}
      >
        {low ? <IconLeaf size={18} /> : <IconSparkles size={18} />}
      </ActionIcon>
    </Tooltip>
  );
}
