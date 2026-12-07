import { useEffect, useEffectEvent, useState } from "react";

interface PullToRefreshOptions {
  readonly enabled: boolean;
  readonly refreshing: boolean;
  readonly onRefresh: () => void;
  readonly threshold?: number | undefined;
  readonly maxPull?: number | undefined;
  readonly activationSlop?: number | undefined;
}

const interactiveSelector = 'input, textarea, select, button, [role="slider"]';

function hasScrolledDescendant(target: EventTarget | null, viewport: Element): boolean {
  let node = target instanceof Element ? target : null;
  while (node !== null && node !== viewport) {
    if (node.scrollTop > 0) return true;
    node = node.parentElement;
  }
  return false;
}

export function observePullToRefresh(
  viewport: HTMLDivElement,
  {
    enabled,
    refreshing,
    onRefresh,
    threshold = 56,
    maxPull = 84,
    activationSlop = 8,
  }: PullToRefreshOptions,
  onPull: (distance: number) => void,
) {
  if (!enabled || refreshing) return;

  let start: Touch | null = null;
  let pulling = false;
  let pullDistance = 0;
  const updatePull = (distance: number) => {
    if (distance === pullDistance) return;
    pullDistance = distance;
    onPull(distance);
  };

  const reset = () => {
    start = null;
    pulling = false;
    updatePull(0);
  };

  const onTouchStart = (event: TouchEvent) => {
    reset();
    if (event.touches.length !== 1 || viewport.scrollTop > 0) return;
    if (hasScrolledDescendant(event.target, viewport)) return;
    if (event.target instanceof Element && event.target.closest(interactiveSelector)) return;
    start = event.touches[0] ?? null;
  };

  const onTouchMove = (event: TouchEvent) => {
    if (start === null) return;
    const touch = event.touches[0];
    if (event.touches.length !== 1 || touch?.identifier !== start.identifier) {
      reset();
      return;
    }

    if (viewport.scrollTop > 0) {
      reset();
      return;
    }

    const deltaX = touch.clientX - start.clientX;
    const deltaY = touch.clientY - start.clientY;
    if (!pulling) {
      if (Math.abs(deltaX) > Math.abs(deltaY) && Math.abs(deltaX) >= activationSlop) {
        reset();
        return;
      }
      if (deltaY <= -activationSlop) {
        reset();
        return;
      }
      if (deltaY < activationSlop) {
        return;
      }
      if (Math.abs(deltaX) > Math.abs(deltaY)) {
        reset();
        return;
      }
      pulling = true;
    }

    const effectivePull = Math.max(0, deltaY - activationSlop);
    if (effectivePull <= 0) {
      updatePull(0);
      return;
    }

    updatePull(Math.min(maxPull, effectivePull * 0.45));
    if (pullDistance > 0 && event.cancelable) event.preventDefault();
  };

  const onTouchEnd = (event: TouchEvent) => {
    const shouldRefresh =
      start !== null && pulling && event.touches.length === 0 && pullDistance >= threshold;
    reset();
    if (shouldRefresh) onRefresh();
  };

  const cancelMultiTouch = (event: TouchEvent) => {
    if (event.touches.length > 1) reset();
  };

  const listeners = new AbortController();
  const passive = { passive: true, signal: listeners.signal };
  // A second finger can land outside the viewport while the first finger is pulling it.
  viewport.ownerDocument.addEventListener("touchstart", cancelMultiTouch, {
    ...passive,
    capture: true,
  });
  viewport.addEventListener("touchstart", onTouchStart, passive);
  viewport.addEventListener("touchmove", onTouchMove, { passive: false, signal: listeners.signal });
  viewport.addEventListener("touchend", onTouchEnd, passive);
  viewport.addEventListener("touchcancel", reset, passive);
  return () => listeners.abort();
}

export function usePullToRefresh(
  viewport: HTMLDivElement | null,
  { enabled, refreshing, onRefresh, threshold, maxPull, activationSlop }: PullToRefreshOptions,
) {
  const [pullDistance, setPullDistance] = useState(0);
  if ((!enabled || refreshing || viewport === null) && pullDistance !== 0) {
    setPullDistance(0);
  }

  const refresh = useEffectEvent(onRefresh);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Native touchmove must be non-passive to suppress overscroll during a pull.
  useEffect(() => {
    if (viewport === null) return;
    return observePullToRefresh(
      viewport,
      { enabled, refreshing, onRefresh: () => refresh(), threshold, maxPull, activationSlop },
      setPullDistance,
    );
  }, [viewport, enabled, refreshing, threshold, maxPull, activationSlop]);

  return pullDistance;
}
