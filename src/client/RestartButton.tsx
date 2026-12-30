/**
 * Sidebar footer power button + upward menu (重启 / 关机).
 *
 * Icon button matching the account-row action (the remote computer button):
 * transparent, hover tint, secondary-label glyph. In the wide sidebar it is
 * portalled to the end of the account row so it sits at the far right, where
 * it takes the same 42px box, 12px radius and 24px glyph as the remote entry
 * beside it; in the rail (or when no account row exists) it stays a compact
 * 26px icon in the footer. Clicking opens an upward menu anchored above the
 * button; picking an action starts the full-screen restart/shutdown overlay.
 */
import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'
import type {} from '@deepseek-ai/dsh-client-ui-slots'
import { beginPower, getRestartPhase, onRestartChange, NS } from './index.ts'
import { ShutdownConfirm } from './ShutdownConfirm.tsx'
import { motion, radius, shadow } from './theme.ts'

export type RestartButtonProps = { wide: boolean } & PropsLocale<typeof NS>

const MENU_W = 212
const ACCOUNT_ROW_SELECTORS = ['[class*="settingsArea"] [class*="triggerRow"]', '[class*="settingsArea"] .bt-settings-row'] as const
const ACCOUNT_ROW_RETRY_MS = 50
const ACCOUNT_ROW_RETRIES = 40

function isLaidOut(row: Element): boolean {
  return typeof row.getClientRects !== 'function' || row.getClientRects().length > 0
}

/**
 * Mount a host span at the end of the sidebar account row and return it.
 * Mirrors ds-harness-remote's compact entry: the row is host-owned DOM, so it
 * is discovered through stable class-name fragments and retried while the
 * sidebar is still settling. Returns null when disabled or no row exists.
 */
function useAccountRowHost(enabled: boolean): HTMLElement | null {
  const [host, setHost] = useState<HTMLElement | null>(null)
  useEffect(() => {
    if (!enabled) {
      setHost(null)
      return
    }
    let disposed = false
    let timer: ReturnType<typeof setTimeout> | undefined
    let attempt = 0
    let span: HTMLElement | null = null
    let attached = false
    let watched: HTMLElement[] = []
    const resize = typeof ResizeObserver === 'function' ? new ResizeObserver(() => { sync() }) : undefined
    const rows = (): HTMLElement[] =>
      ACCOUNT_ROW_SELECTORS.flatMap(selector => Array.from(document.querySelectorAll<HTMLElement>(selector)))
    function sync(): void {
      if (disposed) return
      if (timer !== undefined) {
        clearTimeout(timer)
        timer = undefined
      }
      const current = rows()
      if (resize !== undefined && (current.length !== watched.length || current.some((row, i) => row !== watched[i]))) {
        resize.disconnect()
        watched = current
        for (const row of current) resize.observe(row)
      }
      const row = current.find(isLaidOut)
      if (row === undefined) {
        if (attached) {
          span?.remove()
          attached = false
          setHost(null)
        }
        if (attempt < ACCOUNT_ROW_RETRIES) {
          attempt += 1
          timer = setTimeout(sync, ACCOUNT_ROW_RETRY_MS)
        }
        return
      }
      attempt = 0
      if (span === null) {
        span = document.createElement('span')
        span.className = 'dsh-power-account-entry'
      }
      if (span.parentElement !== row || !span.isConnected) row.append(span)
      if (!attached) {
        attached = true
        setHost(span)
      }
    }
    const observer = new MutationObserver((records) => {
      if (attached) {
        if (!span?.isConnected) sync()
        return
      }
      if (records.some(record => Array.from(record.addedNodes).some(node => node.nodeType === 1))) sync()
    })
    observer.observe(document.body, { childList: true, subtree: true })
    sync()
    return () => {
      disposed = true
      if (timer !== undefined) clearTimeout(timer)
      observer.disconnect()
      resize?.disconnect()
      span?.remove()
    }
  }, [enabled])
  return enabled ? host : null
}

export function RestartButton(props: RestartButtonProps): JSX.Element {
  const { t } = props
  const [open, setOpen] = useState(false)
  // Shutdown is irreversible (the process exits and must be started manually),
  // so it always passes through a confirm dialog before beginPower('shutdown').
  const [confirming, setConfirming] = useState(false)
  const btnRef = useRef<HTMLButtonElement | null>(null)
  const menuRef = useRef<HTMLDivElement | null>(null)
  // A lifecycle flow is in flight → the power button must not re-trigger.
  // Subscribed reactively so the button flips to disabled the moment a flow
  // starts (and back once it settles).
  const phase = useSyncExternalStore(onRestartChange, getRestartPhase)
  const busy = phase !== 'idle' && phase !== 'error'
  const accountHost = useAccountRowHost(props.wide)

  // Close on outside click or Escape; move focus into the menu on open and
  // back to the trigger on close (WAI-ARIA menu-button pattern).
  useEffect(() => {
    if (!open) return
    const firstItem = menuRef.current?.querySelector<HTMLButtonElement>('[role="menuitem"]')
    firstItem?.focus()
    const onDown = (e: MouseEvent): void => {
      const t = e.target as Node
      if (btnRef.current?.contains(t) || menuRef.current?.contains(t)) return
      setOpen(false)
      btnRef.current?.focus()
    }
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        setOpen(false)
        btnRef.current?.focus()
        return
      }
      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
      e.preventDefault()
      const items = [...(menuRef.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]') ?? [])]
      const idx = items.indexOf(document.activeElement as HTMLButtonElement)
      const delta = e.key === 'ArrowDown' ? 1 : -1
      if (items.length === 0) return
      const next = items[(idx + delta + items.length) % items.length]
      next?.focus()
    }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])

  const pick = (action: 'restart' | 'shutdown'): void => {
    setOpen(false)
    if (action === 'shutdown') {
      // Irreversible — require explicit confirmation in a dialog.
      setConfirming(true)
      return
    }
    beginPower('restart')
  }

  // Anchor the menu above the button, right-aligned to its right edge.
  // No hardcoded menu height: measure the rendered menu via menuRef and offset
  // by its ACTUAL height, so it never overlaps the button regardless of item
  // count, wrapping, or font scaling. Width is responsive: at least 16px gutter
  // on narrow viewports, capped at the menu's comfortable width.
  const anchor = (): React.CSSProperties => {
    const r = btnRef.current?.getBoundingClientRect()
    if (!r) return { display: 'none' }
    const m = menuRef.current?.getBoundingClientRect()
    const menuW = Math.min(MENU_W, Math.max(0, window.innerWidth - 16))
    const menuH = m?.height ?? 84
    return {
      position: 'fixed',
      left: Math.max(8, r.right - menuW),
      top: Math.max(8, r.top - 8 - menuH),
      width: menuW,
    }
  }

  const button = (
    <button
      ref={btnRef}
      type="button"
      className="dsh-power-button dsh-power-icon-button"
      onClick={() => { if (!busy) setOpen(o => !o) }}
      aria-label={t('power')}
      aria-haspopup="menu"
      aria-expanded={open}
      disabled={busy}
      title={busy ? t('powerBusy') : t('powerTitle')}
    >
      {/* power glyph sized by CSS: 16px in the footer, 24px in the account row */}
      {busy ? (
        <svg className="dsh-power-glyph" width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden="true" style={{ flex: '0 0 auto', animation: 'dsh-power-btn-spin 0.9s linear infinite' }}>
          <circle cx="12" cy="12" r="8" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeDasharray="34 16" />
        </svg>
      ) : (
        <svg className="dsh-power-glyph" width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden="true" style={{ flex: '0 0 auto' }}>
          <path d="M12 3v8" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" />
          <path d="M7.5 5.6a8 8 0 1 0 9 0" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" />
        </svg>
      )}
    </button>
  )

  return (
    <>
      <style>{powerKeyframes}</style>
      {accountHost !== null
        ? createPortal(button, accountHost)
        : (
            <span
              className="dsh-power-entry"
              style={{ display: 'inline-flex', alignItems: 'center', marginLeft: props.wide ? 'auto' : undefined }}
            >
              {button}
            </span>
          )}
      {open ? (
        <div
          ref={menuRef}
          role="menu"
          aria-label={t('power')}
          style={{
            ...anchor(),
            zIndex: 1500,
            boxSizing: 'border-box',
            padding: 6,
            borderRadius: radius.surface,
            background: 'var(--dsw-alias-bg-layer-2, rgba(24,28,38,0.97))',
            border: '1px solid var(--dsw-alias-border-l3, rgba(196,211,232,0.31))',
            boxShadow: shadow.surface,
            backdropFilter: 'blur(12px)',
            WebkitBackdropFilter: 'blur(12px)',
            fontFamily: 'inherit',
            fontSize: 14,
            color: 'var(--dsw-alias-label-primary, #f2f6fc)',
            animation: `dsh-power-menu-in ${motion.menu} ${motion.ease}`,
          }}
        >
          <MenuItem
            label={t('restart')}
            title={t('restartHint')}
            onClick={() => pick('restart')}
            glyph={
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" aria-hidden="true" style={{ flex: '0 0 auto' }}>
                <path d="M20 12a8 8 0 1 1-2.34-5.66" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" />
                <path d="M20 3v4h-4" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            }
          />
          <MenuItem
            label={t('shutdown')}
            title={t('shutdownHint')}
            hint={t('shutdownStops')}
            danger
            onClick={() => pick('shutdown')}
            glyph={
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" aria-hidden="true" style={{ flex: '0 0 auto' }}>
                <path d="M12 3v8" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" />
                <path d="M7.5 5.6a8 8 0 1 0 9 0" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" />
              </svg>
            }
          />
        </div>
      ) : null}

      {/* Shutdown confirm dialog: irreversible action, explicit second step. */}
      {confirming ? (
        <ShutdownConfirm
          title={t('shutdownConfirmTitle')}
          body={t('shutdownConfirmBody')}
          confirmLabel={t('confirmShutdown')}
          cancelLabel={t('cancel')}
          onConfirm={() => {
            setConfirming(false)
            beginPower('shutdown')
          }}
          onCancel={() => setConfirming(false)}
        />
      ) : null}
    </>
  )
}

function MenuItem({ label, title, hint, danger, onClick, glyph }: {
  label: string
  title?: string
  /** Small secondary semantics (e.g. "Stops Harness"), 11px at reduced opacity. */
  hint?: string
  /** Shutdown item: error tint appears on hover only — calm by default. */
  danger?: boolean
  onClick: () => void
  glyph: JSX.Element
}): JSX.Element {
  const dangerHover = danger
    ? 'color-mix(in srgb, var(--dsw-alias-state-error-primary, #ff8592) 10%, var(--dsw-alias-bg-layer-2, rgba(24,28,38,0.97)))'
    : 'var(--dsw-alias-interactive-bg-hover, rgba(255,255,255,0.06))'
  return (
    <button
      type="button"
      role="menuitem"
      title={title}
      onClick={onClick}
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 10,
        width: '100%',
        boxSizing: 'border-box',
        minHeight: 38,
        padding: '7px 10px',
        border: 'none',
        borderRadius: radius.control,
        background: 'transparent',
        color: 'var(--dsw-alias-label-primary, #f2f6fc)',
        font: 'inherit',
        fontSize: 14,
        lineHeight: '22px',
        cursor: 'pointer',
        textAlign: 'left',
        whiteSpace: 'nowrap',
        transition: `background ${motion.fast} ${motion.ease}`,
      }}
      onMouseEnter={(e) => { (e.currentTarget as HTMLButtonElement).style.background = dangerHover }}
      onMouseLeave={(e) => { (e.currentTarget as HTMLButtonElement).style.background = 'transparent' }}
    >
      {glyph}
      <span style={{ display: 'flex', alignItems: 'baseline', gap: 8, lineHeight: '22px', whiteSpace: 'nowrap', flex: '1 1 auto', minWidth: 0 }}>
        <span style={{ display: 'block', flex: 'none' }}>{label}</span>
        {hint !== undefined && (
          <span style={{ display: 'block', flex: 'none', fontSize: 11, opacity: 0.55, color: 'var(--dsw-alias-label-secondary, rgba(242,246,252,0.65))' }}>
            {hint}
          </span>
        )}
      </span>
    </button>
  )
}

/** Plugin-owned keyframes (self-contained; namespaced to avoid collisions). */
export const powerKeyframes = `
  .dsh-power-account-entry {
    display: inline-flex;
    align-items: center;
    flex: none;
    order: 1;
  }
  .dsh-power-icon-button {
    box-sizing: border-box;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex: none;
    width: 26px;
    height: 26px;
    min-width: 26px;
    margin: 0;
    padding: 0;
    border: 0;
    border-radius: 6px;
    background: transparent;
    color: var(--dsw-alias-label-secondary, rgba(242, 246, 252, 0.65));
    font: inherit;
    cursor: pointer;
    opacity: 1;
    transition: background ${motion.fast} ${motion.ease}, color ${motion.fast} ${motion.ease}, opacity ${motion.fast} ${motion.ease};
  }
  .dsh-power-icon-button:hover:not(:disabled),
  .dsh-power-icon-button[aria-expanded="true"] {
    background: var(--dsw-alias-interactive-bg-hover, rgba(255, 255, 255, 0.06));
    color: var(--dsw-alias-label-primary, #f2f6fc);
  }
  .dsh-power-icon-button:disabled {
    opacity: 0.45;
    cursor: default;
  }
  .dsh-power-icon-button:focus-visible {
    outline: 2px solid var(--dsw-alias-brand-primary, #4d6bfe);
    outline-offset: 0;
  }
  /* Account-row entry: match the remote computer button beside it
     (ds-harness-remote: 42px box, 12px radius, 24px glyph at 1.5px stroke). */
  .dsh-power-account-entry .dsh-power-icon-button {
    width: 42px;
    height: 42px;
    min-width: 42px;
    border-radius: var(--dsw-radius-md, 12px);
  }
  .dsh-power-account-entry .dsh-power-glyph {
    width: 24px;
    height: 24px;
  }
  .dsh-power-account-entry .dsh-power-glyph :where(path, circle) {
    stroke-width: 1.8;
  }
  @keyframes dsh-power-menu-in {
    from { opacity: 0; transform: translateY(4px); }
    to   { opacity: 1; transform: translateY(0); }
  }
  @keyframes dsh-power-btn-spin {
    to { transform: rotate(360deg); }
  }
`
