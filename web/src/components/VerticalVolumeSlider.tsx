import { useCallback, useEffect, useRef, type PointerEvent as ReactPointerEvent } from 'react';

export interface VerticalVolumeSliderProps {
  value: number;
  onChange: (value: number) => void;
  onChangeEnd: (value: number) => void;
  ariaLabel?: string;
}

function clampValue(value: number): number {
  return Math.min(100, Math.max(0, Math.round(value)));
}

/**
 * Mantine 8 的 Slider 只按 clientX 计算值，CSS 旋转成竖向后拖动会按横向坐标乱跳。
 * 这里用 pointer 事件按 clientY 计算音量，拖动过程只更新本地值，松手才提交一次。
 */
export function VerticalVolumeSlider({
  value,
  onChange,
  onChangeEnd,
  ariaLabel = '音量',
}: VerticalVolumeSliderProps) {
  const trackRef = useRef<HTMLDivElement>(null);
  const draggingRef = useRef(false);
  const latestRef = useRef(value);

  useEffect(() => {
    latestRef.current = value;
  }, [value]);

  const valueFromClientY = useCallback((clientY: number): number | null => {
    const track = trackRef.current;
    if (!track) return null;
    const rect = track.getBoundingClientRect();
    if (rect.height <= 0) return null;
    return clampValue((1 - (clientY - rect.top) / rect.height) * 100);
  }, []);

  const updateFromPointer = (event: ReactPointerEvent<HTMLDivElement>): void => {
    const next = valueFromClientY(event.clientY);
    if (next === null) return;
    latestRef.current = next;
    onChange(next);
  };

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    draggingRef.current = true;
    updateFromPointer(event);
  };

  const finish = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (!draggingRef.current) return;
    draggingRef.current = false;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    onChangeEnd(latestRef.current);
  };

  const onKeyDown = (event: React.KeyboardEvent<HTMLDivElement>): void => {
    const step = event.shiftKey ? 10 : 5;
    let next: number | null = null;
    if (event.key === 'ArrowUp' || event.key === 'ArrowRight') next = latestRef.current + step;
    else if (event.key === 'ArrowDown' || event.key === 'ArrowLeft') next = latestRef.current - step;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = 100;
    if (next === null) return;
    event.preventDefault();
    const clamped = clampValue(next);
    latestRef.current = clamped;
    onChange(clamped);
    onChangeEnd(clamped);
  };

  return (
    <div
      ref={trackRef}
      className="vertical-volume"
      role="slider"
      tabIndex={0}
      aria-label={ariaLabel}
      aria-orientation="vertical"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={value}
      aria-valuetext={`${value}%`}
      onPointerDown={onPointerDown}
      onPointerMove={(event) => {
        if (draggingRef.current) updateFromPointer(event);
      }}
      onPointerUp={finish}
      onPointerCancel={finish}
      onLostPointerCapture={finish}
      onKeyDown={onKeyDown}
    >
      <div className="vertical-volume-fill" style={{ height: `${value}%` }} />
      <div className="vertical-volume-thumb" style={{ bottom: `calc(${value}% - 7px)` }} />
    </div>
  );
}
