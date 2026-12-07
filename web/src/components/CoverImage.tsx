import { Image } from '@mantine/core';
import { IconMusic } from '@tabler/icons-react';
import { useEffect, useMemo, useState, type CSSProperties } from 'react';

export interface CoverImageProps {
  src?: string | null;
  alt?: string;
  /** 方形边长；传 style 宽度时可不传。 */
  size?: number;
  radius?: number;
  style?: CSSProperties;
  className?: string;
  /** 首屏封面不要 lazy（底栏/正在播放）；列表封面默认 lazy。 */
  eager?: boolean;
  iconSize?: number;
}

function withRetryParam(src: string, attempt: number): string {
  try {
    const url = new URL(src, window.location.href);
    url.searchParams.set('ayaka_retry', String(attempt));
    return url.toString();
  } catch {
    return src;
  }
}

/**
 * 封面兜底：部分图床对 Referer/瞬时网络失败敏感，失败一次后会一直显示破图。
 * 这里失败后带 cache-bust 重试一次，仍失败就退回音符占位，不让整行布局塌掉。
 */
export function CoverImage({
  src,
  alt,
  size,
  radius,
  style,
  className,
  eager = false,
  iconSize,
}: CoverImageProps) {
  const [attempt, setAttempt] = useState(0);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setAttempt(0);
    setFailed(false);
  }, [src]);

  const requestSrc = useMemo(() => {
    if (!src) return null;
    return attempt > 0 ? withRetryParam(src, attempt) : src;
  }, [attempt, src]);

  const fallbackStyle: CSSProperties = {
    width: size,
    height: size,
    borderRadius: radius,
    ...style,
  };

  if (!requestSrc || failed) {
    return (
      <div
        className={`cover-fallback${className ? ` ${className}` : ''}`}
        style={fallbackStyle}
        role="img"
        aria-label={alt ?? '无封面'}
      >
        <IconMusic size={iconSize ?? (size !== undefined ? Math.max(14, size * 0.36) : 32)} stroke={1.5} />
      </div>
    );
  }

  return (
    <Image
      src={requestSrc}
      alt={alt}
      referrerPolicy="no-referrer"
      loading={eager ? 'eager' : 'lazy'}
      decoding="async"
      w={size}
      h={size}
      radius={radius}
      fit="cover"
      className={className}
      style={style}
      onError={() => {
        if (attempt === 0) setAttempt(1);
        else setFailed(true);
      }}
    />
  );
}
