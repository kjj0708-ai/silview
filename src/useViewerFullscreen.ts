import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';

export function useViewerFullscreen(viewport: RefObject<HTMLDivElement | null>, enabled: boolean) {
  const desktop = window.silviewDesktop;
  const [active, setActive] = useState(false);
  const [idle, setIdle] = useState(false);
  const timer = useRef<number | undefined>(undefined);
  const fullscreen = enabled && active;

  useEffect(() => {
    if (desktop) {
      const unsubscribe = desktop.onFullscreen(setActive);
      void desktop.setFullscreen().then(setActive);
      return unsubscribe;
    }
    const sync = () => setActive(!!viewport.current && document.fullscreenElement === viewport.current);
    document.addEventListener('fullscreenchange', sync);
    return () => document.removeEventListener('fullscreenchange', sync);
  }, [desktop, viewport]);

  const toggleFullscreen = useCallback(async () => {
    if (desktop) {
      await desktop.setFullscreen(!active);
    } else if (active) {
      if (document.fullscreenElement) await document.exitFullscreen();
      setActive(false);
    } else if (viewport.current) {
      const el = viewport.current;
      try {
        await el.requestFullscreen();
      } catch {
        // Mobile browsers and embedded panels may allow only a viewport-sized view.
        if (viewport.current === el) setActive(true);
      }
    }
  }, [active, desktop, viewport]);

  useEffect(() => {
    if (!enabled && !desktop) setActive(false);
    function onKeyDown(event: KeyboardEvent) {
      if (event.defaultPrevented || event.isComposing || event.repeat || event.ctrlKey || event.altKey || event.metaKey) return;
      const toggleKey = event.code === 'KeyF' || event.key.toLowerCase() === 'f';
      if ((event.key === 'Escape' && active) || (toggleKey && enabled)) {
        if (event.target instanceof HTMLElement && event.target.matches('input, textarea, [contenteditable=true]')) return;
        event.preventDefault();
        void toggleFullscreen();
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [active, desktop, enabled, toggleFullscreen]);

  const showControls = useCallback(() => {
    if (!fullscreen) return;
    setIdle(false);
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setIdle(true), 2400);
  }, [fullscreen]);

  useEffect(() => {
    showControls();
    return () => window.clearTimeout(timer.current);
  }, [showControls]);

  return { fullscreen, idle: fullscreen && idle, toggleFullscreen, showControls };
}
