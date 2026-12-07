import { IconMusic } from '@tabler/icons-react';

/** 固定画布装饰：渐变光晕 + 五线谱纹理 + 低透明度音符，不拦截交互。 */
export function AppBackdrop() {
  return (
    <div className="app-backdrop" aria-hidden>
      <div className="app-blob app-blob-a" />
      <div className="app-blob app-blob-b" />
      <div className="app-blob app-blob-c" />
      <div className="app-staff" />
      <IconMusic className="app-note app-note-a" size={260} stroke={0.8} />
      <IconMusic className="app-note app-note-b" size={140} stroke={1} />
    </div>
  );
}
