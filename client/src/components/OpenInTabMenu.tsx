import { useEffect, useState, type MouseEvent } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';

import { useTabsOptional } from '../lib/tabs';

/**
 * Right-click "Open in new tab" for a project or note card (milestone 38):
 * spread `onContextMenu` on the link and render `menu` beside it. Outside the
 * tabs provider it does nothing and the native context menu stays.
 */
export function useOpenInTabMenu(path: string) {
  const { t } = useTranslation();
  const tabs = useTabsOptional();
  const [at, setAt] = useState<{ x: number; y: number } | null>(null);

  useEffect(() => {
    if (!at) return;
    const close = () => setAt(null);
    const onPointerDown = (e: PointerEvent) => {
      if (!(e.target as HTMLElement | null)?.closest?.('.context-menu')) close();
    };
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && close();
    window.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKey);
    window.addEventListener('blur', close);
    window.addEventListener('resize', close);
    document.addEventListener('scroll', close, true);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('blur', close);
      window.removeEventListener('resize', close);
      document.removeEventListener('scroll', close, true);
    };
  }, [at]);

  const onContextMenu = tabs
    ? (e: MouseEvent) => {
        e.preventDefault();
        e.stopPropagation();
        setAt({ x: e.clientX, y: e.clientY });
      }
    : undefined;

  const menu =
    at && tabs
      ? createPortal(
          <div className="context-menu" style={{ left: Math.min(at.x, window.innerWidth - 180), top: Math.min(at.y, window.innerHeight - 48) }} role="menu">
            <button
              type="button"
              role="menuitem"
              className="context-menu-item"
              autoFocus
              onClick={(e) => {
                // The menu is portaled, but React events still bubble to the
                // card's link — don't let this click navigate it too.
                e.preventDefault();
                e.stopPropagation();
                setAt(null);
                tabs.openTab(path);
              }}
            >
              {t('tabs.openInNewTab')}
            </button>
          </div>,
          document.body,
        )
      : null;

  return { onContextMenu, menu };
}
