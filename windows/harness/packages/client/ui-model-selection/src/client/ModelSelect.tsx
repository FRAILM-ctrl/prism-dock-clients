/**
 * Shares the Session's model directory with /model (Figma 496:26454). Search keeps keyboard focus while
 * arrows move the highlight. On mobile, focus search only after explicit input. Report failed selections
 * in a toast and offer catalog retries inside the menu.
 * @see [Model and effort](../../README.md#model-and-effort)
 */
import { MenuGroup, MenuSurface, observeStickyMenuGroups } from '@deepseek-ai/dsh-client-ui-primitives/client'
import {
  useCallback, useEffect, useEffectEvent, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore,
  type ChangeEvent, type CSSProperties, type KeyboardEvent, type FocusEvent, type PointerEvent,
} from 'react'
import clsx from 'clsx'
import type {} from '@deepseek-ai/dsh-agent-team/client'
import type { ModelSelection } from '@deepseek-ai/dsh-api-remotes/client'
import type { ModelReasoningEffort } from '@deepseek-ai/dsh-api-settings-controller/types'
import {
  IconCheckOutlineRegular, IconChevronDownOutlineRegular, IconChevronRightOutlineRegular, IconCloseFillRegular,
  IconDataOutlineRegular, IconRefreshOutlineRegular, IconWarningOutlineRegular, Input, StateDot, Tag, Toast,
  modalSelector, observeComposition,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { PropsLocale, PropsRenderSlots, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
// Type-only: the `useMobile` standard prop merge.
import type {} from '@deepseek-ai/dsh-client-ui-responsive/client'
import type { ModelLabelOwner, ModelMenuControls, ModelMenuPaneRef, ModelSelectInjected } from './slots.ts'
import css from './ModelSelect.module.css'
import { TextSearchIndex } from '@deepseek-ai/dsh-util-text-search'
import { pickerGroups } from './provider-order.ts'

/** Which pane the dropdown shows: the root menu, one drilled-in list, or a plugin-owned detail pane. */
type Pane =
  | { kind: 'root' }
  | { kind: 'model' }
  | { kind: 'effort' }
  | { kind: 'detail'; pane: ModelMenuPaneRef }

/** Any pane reached by drilling from the root menu. */
type DrilledPane = Exclude<Pane, { kind: 'root' }>

const ROOT_PANE: Pane = { kind: 'root' }
const MODEL_PANE: DrilledPane = { kind: 'model' }

// DeepSeek's own routes accept `off` in requests, but conversations with thinking
// disabled give poor results, so the seat offers it only as the model's default.
const OFF_HIDDEN_PROVIDERS: ReadonlySet<string> = new Set(['deepseek-account', 'deepseek-official'])

/** One dynamic effort row; undefined means preserve the provider default. */
interface EffortChoice {
  key: string
  effort: string | undefined
  label: string
}

const PERSISTENT_HOLD_MS = 700
const EFFORT_TRANSITION_MS = 240

interface EffortDrag {
  pointer: number
  startX: number
  startY: number
  fromSwitch: boolean
  moved: boolean
  rail: DOMRect
  mode: DOMRect | undefined
}

interface EffortPreview {
  index: number
  original: string | undefined
  drag?: EffortDrag
  position?: number
  reach?: number
  hold?: 'charging' | 'ready' | undefined
}

// Follow the pointer between stop centers. Only the label snaps while dragging.
// Ease the last stretch to a stop a quarter of the way into the separate switch.
function pointedStep({ rail, mode }: EffortDrag, count: number, x: number) {
  const position = Math.min(1, Math.max(0, (x - rail.left) / rail.width))
  const index = Math.round(position * (count - 1))
  let reach = 0
  if (mode && mode.width > 0 && x > rail.right) {
    const pull = Math.min(1, (x - rail.right) / Math.max(1, mode.left + mode.width / 4 - rail.right))
    reach = pull * (2 - pull)
  }
  return { index, position, reach }
}

/** Keep the preview local. Only a release, explicit key activation or label click chooses an effort. */
function PrismEffort({ levels, effort, value, stale, supportsPersistent, disabled, pending, choose, t }: PropsLocale<'model'> & {
  levels: readonly EffortChoice[]
  effort: string | undefined
  value: string
  stale: boolean
  supportsPersistent: boolean
  disabled: boolean
  pending: string | undefined
  choose: (effort: string | undefined) => void
}) {
  const id = useId()
  const railRef = useRef<HTMLDivElement | null>(null)
  const modeRef = useRef<HTMLButtonElement | null>(null)
  const [preview, setPreview] = useState<EffortPreview | null>(null)
  if (preview && (disabled || preview.original !== effort)) setPreview(null)
  const charging = preview?.hold === 'charging'
  // This timer only arms the local preview. Leaving the target or losing the
  // gesture discards the entire hold, even after the animation has finished.
  useEffect(() => {
    if (!charging) return
    const timer = setTimeout(() => {
      setPreview(current => current?.hold === 'charging' ? { ...current, hold: 'ready' } : current)
    }, PERSISTENT_HOLD_MS)
    return () => clearTimeout(timer)
  }, [charging])

  const selected = levels.findIndex(level => level.effort === effort)
  const target = preview?.index ?? (pending === undefined ? selected : levels.findIndex(level => level.effort === pending))
  const count = levels.length
  const persistent = supportsPersistent && effort === 'persistent'
  const starry = preview?.hold === 'ready' || (target < 0 && supportsPersistent && (pending ?? effort) === 'persistent')
  const shown = starry ? -1 : target
  const caption = starry ? t('effort.persistentTitle') : levels[shown]?.label ?? value
  const ultra = levels[shown]?.effort === 'ultra'
  const binary = count === 2 && levels[0]?.effort === 'disabled' && levels[1]?.effort === 'enabled'
  const slider = count > 1 && !binary
  const position = starry ? 1 : preview?.position ?? shown / Math.max(1, count - 1)
  const limit = t('effort.persistentLimit')
  const mode = t('effort.persistent')
  const style: CSSProperties & Record<'--reach', number> = { '--reach': preview?.reach ?? 0 }
  const timing: CSSProperties & Record<'--hold-time', string> = { '--hold-time': `${PERSISTENT_HOLD_MS}ms` }

  const activate = (index: number): void => {
    const level = levels[index]
    if (!disabled && level) choose(index === selected ? undefined : level.effort)
  }
  const start = (event: PointerEvent<HTMLDivElement>): void => {
    const rail = railRef.current
    if (!rail || disabled || preview?.drag || event.button !== 0 || !event.isPrimary) return
    const drag: EffortDrag = {
      pointer: event.pointerId, startX: event.clientX, startY: event.clientY, moved: false,
      fromSwitch: modeRef.current?.contains(event.target as Node) === true,
      rail: rail.getBoundingClientRect(), mode: modeRef.current?.getBoundingClientRect(),
    }
    if (drag.rail.width <= 0) return
    event.preventDefault()
    rail.focus({ preventScroll: true })
    try {
      rail.setPointerCapture(event.pointerId)
    } catch {
      // Window listeners below still cover the active document.
    }
    const step = drag.fromSwitch ? { index: selected } : pointedStep(drag, count, event.clientX)
    setPreview({ ...step, original: effort, drag })
  }
  // The slider has pointer capture, but a webview may reject capture or
  // retarget an event to the document. Track only this pointer for the whole
  // gesture, even if it crosses the flyout, and discard it on focus loss.
  const sampleDrag = useEffectEvent((event: globalThis.PointerEvent) => {
    const drag = preview?.drag
    if (!drag || event.pointerId !== drag.pointer || disabled) return
    if (event.type === 'lostpointercapture' && event.target !== railRef.current) return
    const moved = drag.moved || Math.abs(event.clientX - drag.startX) > 5
    const step = pointedStep(drag, count, event.clientX)
    if (event.type === 'pointermove') {
      if (drag.fromSwitch && !moved) return
      setPreview(current => {
        if (current?.drag?.pointer !== drag.pointer) return current
        if (step.position === current.position && step.reach === current.reach && moved === current.drag.moved) return current
        let hold: EffortPreview['hold']
        if (step.reach === 1) hold = persistent ? 'ready' : current.hold ?? 'charging'
        return { ...step, hold, original: effort, drag: { ...drag, moved: moved || current.drag.moved } }
      })
      return
    }
    setPreview(null)
    if (event.type !== 'pointerup') return
    // Keep a direct tap inside its button. A drag instead follows X across
    // the whole window, without requiring a precise landing or a second click.
    const tap = !moved && Math.abs(event.clientY - drag.startY) <= 5
    const button = drag.mode
    if (button && button.width > 0 && event.clientX >= button.left) {
      if (drag.fromSwitch && tap && event.clientX <= button.right
        && event.clientY >= button.top && event.clientY <= button.bottom) {
        choose(persistent ? undefined : 'persistent')
      } else if (step.reach === 1 && preview.hold === 'ready' && !persistent) choose('persistent')
      return
    }
    if (step.index !== selected || (tap && !drag.fromSwitch && step.index === preview.index)) activate(step.index)
  })
  const pointer = preview?.drag?.pointer
  useLayoutEffect(() => {
    const view = railRef.current?.ownerDocument.defaultView
    if (pointer === undefined || !view) return
    const sample = (event: globalThis.PointerEvent): void => { sampleDrag(event) }
    const abort = (): void => { setPreview(null) }
    const events = ['pointermove', 'pointerup', 'pointercancel', 'lostpointercapture'] as const
    for (const name of events) view.addEventListener(name, sample, true)
    view.addEventListener('blur', abort)
    return () => {
      for (const name of events) view.removeEventListener(name, sample, true)
      view.removeEventListener('blur', abort)
    }
  }, [pointer])
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (disabled || event.nativeEvent.isComposing) return
    if (event.key === 'Tab' && (event.shiftKey || !preview)) return
    let next = shown
    switch (event.key) {
      case 'Escape':
        if (!preview) return
        setPreview(null)
        break
      case 'ArrowLeft': next = Math.max(0, shown - 1); break
      case 'ArrowRight': next = Math.min(count - 1, shown + 1); break
      case 'Home': next = 0; break
      case 'End': next = count - 1; break
      case 'Tab':
      case 'Enter':
      case ' ':
        if (preview?.drag || event.repeat) break
        if (preview && shown === selected) setPreview(null)
        else activate(shown)
        break
      default: return // Up and down still navigate between menu rows.
    }
    event.preventDefault()
    event.stopPropagation()
    if (next !== shown && !preview?.drag) setPreview({ index: next, original: effort })
  }

  const navigatePair = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (event.nativeEvent.isComposing || !binary) return
    const first = event.key === 'ArrowLeft' || event.key === 'Home'
    if (!first && event.key !== 'ArrowRight' && event.key !== 'End') return
    event.preventDefault()
    event.currentTarget.querySelectorAll<HTMLButtonElement>('button')[first ? 0 : 1]?.focus()
  }

  return (
    <>
      {stale && (
        <button
          type="button"
          role="menuitem"
          data-clear-effort=""
          className={css.clearEffort}
          disabled={disabled}
          onClick={() => { choose(undefined) }}
        >{t('effort.clearStale')}</button>
      )}
      {/* Grow between the model and the bottom-anchored track, not below the thumb. */}
      {(ultra || charging) && (
        <div className={css.quota} role="status" data-charging={charging ? '' : undefined}>
          <span>{charging ? t('effort.hold') : t('effort.quota')}</span>
        </div>
      )}
      {(count > 0 || supportsPersistent) && (
        <div className={css.power} role="group" aria-label={t('menu.effort')} aria-describedby={id}>
          {/* A pending hold announces its prompt separately from the current stop. */}
          {charging && <span id={id} hidden>{caption}</span>}
          <div
            className={css.controls}
            style={{ ...timing, ...style }}
            data-dragging={preview?.drag !== undefined ? '' : undefined}
            data-charging={charging ? '' : undefined}
            data-persistent={starry ? '' : undefined}
            data-link={slider && supportsPersistent && shown === count - 1 ? '' : undefined}
            onPointerDown={start}
          >
            {slider && (
              <div
                ref={railRef}
                role="slider"
                data-effort-slider=""
                tabIndex={disabled ? -1 : 0}
                aria-disabled={disabled}
                aria-label={t('menu.effort')}
                aria-description={persistent ? `${t('effort.exitPersistent')}. ${t('effort.sliderKeys')}` : t('effort.sliderKeys')}
                aria-valuemin={shown < 0 ? 0 : 1}
                aria-valuemax={count}
                aria-valuenow={shown + 1}
                aria-valuetext={caption}
                className={css.slider}
                onBlur={() => { if (!preview?.drag) setPreview(null) }}
                onKeyDown={onKeyDown}
              >
                {(shown >= 0 || starry) && (
                  <span className={css.fill} aria-hidden="true" data-ultra={ultra || starry ? '' : undefined}
                    style={{ right: `${100 - 100 * position}%` }} />
                )}
                {levels.map((level, index) => (
                  <span
                    key={level.key}
                    className={css.tick}
                    style={{ left: `${100 * index / (count - 1)}%` }}
                    aria-hidden="true"
                    title={index === selected ? `${level.label} · ${t('effort.clear')}` : level.label}
                    data-filled={index < position * (count - 1) ? '' : undefined}
                  />
                ))}
                {(shown >= 0 || starry) && (
                  <span className={css.thumb} data-thumb="" aria-hidden="true"
                    style={{ left: `${100 * position}%` }} />
                )}
              </div>
            )}
            {!slider && count > 0 && (
              <div className={css.segments} data-pair={binary ? '' : undefined} onKeyDown={navigatePair}>
                {levels.map((level, index) => (
                  <button
                    key={level.key}
                    type="button"
                    role="menuitemradio"
                    aria-checked={index === selected}
                    data-effort-step=""
                    data-off={level.effort === 'disabled' ? '' : undefined}
                    tabIndex={index === Math.max(0, selected) ? 0 : -1}
                    className={css.segment}
                    title={index === selected ? t('effort.clear') : level.label}
                    disabled={disabled}
                    onClick={() => { activate(index) }}
                  >
                    {level.label}
                  </button>
                ))}
              </div>
            )}
            {count === 0 && <span className={css.modeLabel}>{mode}</span>}
            {supportsPersistent && slider && (
              <svg className={css.bridge} aria-hidden="true" viewBox="0 0 40 32">
                <path d="M0 1C11 1 12 13 20 13S29 1 40 1V31C29 31 28 19 20 19S11 31 0 31Z" />
              </svg>
            )}
            {supportsPersistent && (
              <button
                ref={modeRef}
                type="button"
                role="switch"
                className={css.infinity}
                aria-label={mode}
                aria-description={limit}
                aria-checked={persistent}
                title={`${mode} · ${limit}`}
                disabled={disabled}
                onClick={event => {
                  // Pointer activation on a draggable rail is settled by its captured release.
                  if (!slider || event.detail === 0) choose(persistent ? undefined : 'persistent')
                }}
              >
                <svg aria-hidden="true" width="22" height="16" viewBox="0 0 22 16" fill="none">
                  <path d="M11 8C8.8 5 7.4 3.5 5.4 3.5a4.5 4.5 0 0 0 0 9C9.6 12.5 12.4 3.5 16.6 3.5a4.5 4.5 0 0 1 0 9C14.6 12.5 13.2 11 11 8Z"
                    stroke="currentColor" strokeWidth="2" />
                </svg>
              </button>
            )}
          </div>
        </div>
      )}
      <div
        className={css.powerHeader}
        style={timing}
        data-charging={charging ? '' : undefined}
        data-ultra={ultra ? '' : undefined}
        data-persistent={starry ? '' : undefined}
      >
        <span id={charging ? undefined : id} role="heading" aria-level={2} data-effort-value="">
          {charging ? t('effort.persistentTitle') : caption}
        </span>
        {pending !== undefined && <StateDot state="ongoing" />}
        {selected >= 0 && (
          <button
            type="button"
            role="menuitem"
            className={css.reset}
            data-clear-effort=""
            aria-label={t('effort.reset')}
            title={t('effort.reset')}
            disabled={disabled}
            onClick={() => { choose(undefined) }}
          ><IconRefreshOutlineRegular size={14} /></button>
        )}
      </div>
    </>
  )
}

/**
 * Render the composer model seat.
 * @param props - Composer lock, Session hooks, model directory, menu slots and locale.
 * @returns the trigger and, while open, the two-level menu.
 */
export function ModelSelect(
  { locked, available, directory, load, select, resolveText, t, renderSlot, useProjection, useMobile, useDocumentPortal }:
  ModelSelectInjected & PropsLocale<'model'>
    & Pick<PropsRuntime<'conversation.input.model'>, 'locked' | 'useProjection' | 'useMobile' | 'useDocumentPortal'>
    & Omit<PropsRenderSlots<'conversation.input.model.label' | 'conversation.input.model.teamIcon' | 'conversation.input.model.options' | 'conversation.input.model.pane'>, 'SessionProvider'>,
) {
  const state = useSyncExternalStore(
    fn => directory.subscribe(fn),
    () => directory.getSnapshot(),
  )
  const teamEnabled = useProjection('agentTeam', team => team?.enabled === true)
  const mobile = useMobile()
  const Portal = useDocumentPortal()
  const [open, setOpen] = useState(false)
  const [pane, setPane] = useState<Pane>(ROOT_PANE)
  const [query, setQuery] = useState('')
  const [highlightedIndex, setHighlightedIndex] = useState<number | null>(null)
  const [selectionFocus, setSelectionFocus] = useState(false)
  // The in-menu error strip serves catalog loads (its Retry re-runs the
  // load); a rejected SELECTION announces through the transient toast
  // instead, so the strip renders only while the latest failure-capable
  // action was a load.
  const lastActionRef = useRef<'load' | 'select'>('load')
  const [toast, setToast] = useState<{ seq: number; text: string } | null>(null)
  const toastSeq = useRef(0)
  const rootRef = useRef<HTMLDivElement | null>(null)
  const triggerRef = useRef<HTMLButtonElement | null>(null)
  const searchRef = useRef<HTMLInputElement | null>(null)
  const menuRef = useRef<HTMLDivElement | null>(null)
  const closeTimer = useRef<number | undefined>(undefined)
  const cancelClose = useCallback((): void => {
    if (closeTimer.current !== undefined) window.clearTimeout(closeTimer.current)
    closeTimer.current = undefined
  }, [])
  useLayoutEffect(() => cancelClose, [cancelClose, open, pane, locked, available, state.current?.model, state.current?.provider])
  const groupsRef = useRef<HTMLDivElement | null>(null)
  const itemRefs = useRef<(HTMLButtonElement | null)[]>([])
  const id = useId()
  const anchorStyle: CSSProperties & Record<'--dsh-model-anchor', string> = {
    '--dsh-model-anchor': `--dsh-model-${id.replace(/[^\w-]/g, '')}`,
  }

  const accountProviderName = t('provider.account')
  const groups = useMemo(() => pickerGroups(state.groups, accountProviderName).map(group => ({
    ...group, provider: { id: group.id, name: group.name },
  })), [state.groups, accountProviderName])
  const choices = useMemo(() => groups.flatMap(group => group.models.map(model => ({ group, model }))), [groups])
  const isPrism = state.current?.provider.startsWith('myarthub-') === true
  const showSearch = choices.length > (isPrism ? 1 : 4)
  const groupIndexes = useMemo(() => groups.map(group => ({
    group, index: new TextSearchIndex(group.models, model => ({ fuzzy: [model.name, model.id], substring: [model.description] })),
  })), [groups])
  const filteredGroups = useMemo(() => groupIndexes.map(({ group, index }) => ({
    ...group, models: index.search(showSearch ? query : ''),
  })).filter(group => group.models.length > 0), [groupIndexes, query, showSearch])
  const visibleModels = useMemo(() => filteredGroups.flatMap(group => group.models.map(model => ({
    provider: group.id, model: model.id,
  }))), [filteredGroups])
  const currentVisibleIndex = visibleModels.findIndex(model =>
    model.provider === state.current?.provider && model.model === state.current.model)
  const activeModelIndex = Math.min(highlightedIndex ?? Math.max(0, currentVisibleIndex), visibleModels.length - 1)
  const selectedIndex = state.current === null
    ? -1
    : choices.findIndex(c => c.group.id === state.current?.provider && c.model.id === state.current.model)
  const currentChoice = choices[selectedIndex]
  const reasoning = currentChoice?.model.reasoning
  const prismRoot = pane.kind === 'root' && isPrism && currentChoice !== undefined
  const defaultEffort = isPrism ? undefined : reasoning?.defaultEffort
  const effectiveEffort = state.current?.reasoningEffort ?? defaultEffort
  const effortName = useCallback((level: ModelReasoningEffort): string => {
    if (!isPrism) return level.name
    switch (level.id) {
      case 'enabled': return t('effort.enabled')
      case 'disabled': return t('effort.disabled')
      case 'minimal': return t('effort.minimal')
      case 'low': return t('effort.low')
      case 'medium': return t('effort.medium')
      case 'high': return t('effort.high')
      case 'xhigh': return t('effort.xhigh')
      case 'max': return t('effort.max')
      case 'ultra': return t('effort.ultra')
      case 'persistent': return t('effort.persistent')
      default: return level.name
    }
  }, [isPrism, t])
  const activeLevel = reasoning?.efforts.find(level => level.id === effectiveEffort)
  const staleEffort = isPrism && state.status === 'ready' && state.routable === true
    && currentChoice !== undefined && state.current?.reasoningEffort !== undefined && !activeLevel
  let effortLabel: string | undefined
  if (activeLevel) effortLabel = effortName(activeLevel)
  else if (staleEffort) effortLabel = t('effort.stale')
  else if (!isPrism && currentChoice !== undefined) {
    if (reasoning === undefined) effortLabel = state.retainedEffort
    else effortLabel = effectiveEffort ?? t('effort.providerDefault')
  }
  const hidesOff = currentChoice !== undefined && OFF_HIDDEN_PROVIDERS.has(currentChoice.group.id)
  const effortChoices = useMemo<readonly EffortChoice[]>(() => {
    if (reasoning === undefined) return []
    const offered = reasoning.efforts.filter(level => {
      if (isPrism) return level.id !== 'persistent'
      return !hidesOff || level.id !== 'off' || level.id === reasoning.defaultEffort
    })
    // Only a true on/off pair has a fixed visual order. Preserve all provider-defined scales.
    if (isPrism && offered.length === 2 && offered[0]?.id === 'enabled' && offered[1]?.id === 'disabled') offered.reverse()
    return [
      ...reasoning.defaultEffort === undefined && !isPrism
        ? [{ key: 'provider-default', effort: undefined, label: t('effort.providerDefault') }]
        : [],
      ...offered.map((effort: ModelReasoningEffort) => ({
        key: `effort:${effort.id}`,
        effort: effort.id,
        label: effortName(effort),
      })),
    ]
  }, [reasoning, hidesOff, t, isPrism, effortName])
  const supportsPersistent = isPrism && reasoning?.efforts.some(level => level.id === 'persistent') === true
  let scaleValue = effortLabel ?? t('effort.modelDecides')
  if (activeLevel?.id === 'persistent') scaleValue = t('effort.persistentTitle')
  else if (!staleEffort && !supportsPersistent && effortChoices.length === 0) scaleValue = t('effort.unavailable')
  const { pending } = state
  const busy = pending !== null
  const pendingHere = pending !== null && pending.provider === state.current?.provider && pending.model === state.current.model

  const reload = (): void => {
    lastActionRef.current = 'load'
    load()
  }

  // Listen after local controls and the desktop shortcut router. Only the owning
  // composer (or the sole visible seat when focus is on the page) may toggle.
  useEffect(() => {
    const button = triggerRef.current
    if (!available || !isPrism || locked || !button) return
    const doc = button.ownerDocument
    const composition = observeComposition(doc)
    const toggle = (event: globalThis.KeyboardEvent): void => {
      if (!event.ctrlKey || !event.shiftKey || event.altKey || event.metaKey || event.repeat || event.defaultPrevented
        || (event.code ? event.code !== 'KeyM' : event.key.toLowerCase() !== 'm')
        || event.key === 'Dead' || event.getModifierState('AltGraph') || composition.guards(event)) return
      const menu = menuRef.current
      const modal = [...doc.querySelectorAll(modalSelector)].at(-1)
      if (modal && modal !== menu && !modal.contains(menu ?? button)) return
      const target = event.target instanceof Element ? event.target : doc.activeElement
      const card = target?.closest('[data-composer-card]')
      if (card && !card.contains(button)) return
      if (!menu && !card && target !== button) {
        if (target?.closest('input, textarea, select, [contenteditable="true"], .xterm')) return
        const visible = [...doc.querySelectorAll<HTMLElement>('[data-prism-model-trigger]')]
          .filter(item => !item.closest('[hidden], [inert], [aria-hidden="true"]') && item.checkVisibility?.() !== false)
        if (visible.length !== 1 || visible[0] !== button) return
      }
      event.preventDefault()
      button.click()
    }
    doc.defaultView?.addEventListener('keydown', toggle)
    return () => {
      doc.defaultView?.removeEventListener('keydown', toggle)
      composition.dispose()
    }
  }, [available, isPrism, locked])

  useEffect(() => {
    if (!open) return
    const closeOutside = (event: MouseEvent): void => {
      // The portaled card is outside the trigger subtree; check both.
      if (rootRef.current?.contains(event.target as Node) === true) return
      if (menuRef.current?.contains(event.target as Node) === true) return
      setOpen(false)
    }
    // WebKit touch taps on non-clickable areas dispatch pointerdown without mousedown.
    document.addEventListener('pointerdown', closeOutside)
    document.addEventListener('mousedown', closeOutside)
    return () => {
      document.removeEventListener('pointerdown', closeOutside)
      document.removeEventListener('mousedown', closeOutside)
    }
  }, [open])

  useLayoutEffect(() => {
    if (!showSearch) {
      setQuery('')
      setHighlightedIndex(null)
    }
  }, [showSearch])

  // Pane switches unmount the focused row; restore focus inside the menu so
  // keyboard navigation remains available.
  const paneFocus = useRef<'drill' | DrilledPane | null>(null)
  const previous = useRef({ showSearch, prismRoot })
  useEffect(() => {
    const changedSearchMode = previous.current.showSearch !== showSearch
    const wasPrismRoot = previous.current.prismRoot
    previous.current = { showSearch, prismRoot }
    if (open && wasPrismRoot && pane.kind === 'root' && currentChoice === undefined) {
      paneFocus.current = 'drill'
      setPane(MODEL_PANE)
      return
    }
    let intent = paneFocus.current
    paneFocus.current = null
    if (pane.kind === 'model' && changedSearchMode) intent ??= 'drill'
    // A refresh can remove the focused step or switch while the menu stays open.
    if (open && wasPrismRoot && pane.kind === 'root' && document.activeElement === document.body) {
      const clear = menuRef.current?.querySelector<HTMLButtonElement>('[data-clear-effort]:enabled')
      if (clear) { clear.focus(); return }
      intent ??= MODEL_PANE
    }
    if (!open || intent === null) return
    if (intent === 'drill') {
      if (pane.kind === 'detail') {
        // A detail pane places its own initial focus (autoFocus commits before
        // this effect); otherwise the surface keeps the menu's keys reachable.
        if (menuRef.current?.contains(document.activeElement) !== true) (menuRef.current ?? triggerRef.current)?.focus()
        return
      }
      if (pane.kind === 'model' && showSearch && !mobile) {
        searchRef.current?.focus()
        return
      }
      // The checked row is the value in use; a pane without one opens on its
      // first row.
      const checked = menuRef.current?.querySelector<HTMLElement>('[role="menuitemradio"][aria-checked="true"]:not([disabled])')
      const target = checked ?? itemRefs.current.find(item => item !== null && !item.disabled)
      // Rows a selection in flight disabled cannot take the keyboard; the
      // trigger does, so the card's keys still reach the menu.
      ;(target ?? triggerRef.current)?.focus()
      return
    }
    const cell = intent.kind === 'detail'
      ? Array.from(menuRef.current?.querySelectorAll<HTMLButtonElement>('[data-model-menu-pane]') ?? [])
        .find(button => button.dataset.modelMenuPane === intent.pane.key)
      : itemRefs.current[intent.kind === 'effort' ? 1 : 0]
    ;(cell !== null && cell !== undefined && !cell.disabled ? cell : triggerRef.current)?.focus()
  }, [open, pane, showSearch, mobile, prismRoot, currentChoice, staleEffort])

  useEffect(() => {
    const viewport = groupsRef.current
    if (viewport === null) return
    return observeStickyMenuGroups(viewport)
  }, [available, open, pane, filteredGroups])

  useLayoutEffect(() => {
    if (open && pane.kind === 'model' && activeModelIndex >= 0) {
      itemRefs.current[activeModelIndex]?.scrollIntoView({ block: 'nearest' })
    }
  }, [open, pane, activeModelIndex, visibleModels])

  const changeQuery = useCallback((next: string): void => {
    setQuery(next)
    setHighlightedIndex(0)
  }, [])
  const updateQuery = useCallback((event: ChangeEvent<HTMLInputElement>): void => {
    changeQuery(event.target.value)
  }, [changeQuery])
  const dismissToast = useCallback((): void => { setToast(null) }, [])

  if (pane.kind === 'effort' && isPrism) setPane(ROOT_PANE)
  if (!available) return null

  const show = (): void => {
    setSelectionFocus(false)
    triggerRef.current?.focus()
    setQuery('')
    setHighlightedIndex(null)
    if (currentChoice === undefined) paneFocus.current = 'drill'
    setPane(currentChoice === undefined ? MODEL_PANE : ROOT_PANE)
    setOpen(true)
    reload()
  }

  const close = (restoreFocus = false): void => {
    setOpen(false)
    setPane(ROOT_PANE)
    if (restoreFocus) queueMicrotask(() => { triggerRef.current?.focus() })
  }

  const closeAfterSelection = (): void => {
    setSelectionFocus(true)
    close(true)
  }

  const drill = (next: DrilledPane): void => {
    setQuery('')
    setHighlightedIndex(null)
    paneFocus.current = 'drill'
    setPane(next)
  }

  /** Leave a drilled pane for the root one, handing the keyboard back to its cell. */
  const back = (from: DrilledPane): void => {
    paneFocus.current = from
    setPane(ROOT_PANE)
  }

  const controls: ModelMenuControls = {
    locked: locked || busy,
    dismiss: () => {
      close()
      triggerRef.current?.focus()
    },
    reportFailure: (message) => { setToast({ seq: ++toastSeq.current, text: message }) },
  }

  const moveFocus = (offset: number): void => {
    const items = Array.from(menuRef.current?.querySelectorAll<HTMLElement>('[role]') ?? []).filter(item => {
      if (item.hasAttribute('data-effort-slider')) return item.tabIndex === 0
      return item.matches('button:enabled:is([role="menuitem"], [role="menuitemradio"], [role="switch"])')
        && (!item.hasAttribute('data-effort-step') || item.tabIndex === 0)
    })
    if (items.length === 0) return
    // One stop per row for vertical navigation, even after moving horizontally.
    const focused = document.activeElement
    const active = items.findIndex(item => item === focused
      || (item.hasAttribute('data-effort-step') && focused?.hasAttribute('data-effort-step')))
    // Focus outside the rows (the trigger, which keeps it while the menu
    // opens) enters at the end the step comes from: the first row forward,
    // the last row backward.
    const next = active === -1
      ? (offset > 0 ? 0 : items.length - 1)
      : (active + offset + items.length) % items.length
    items[next]?.focus()
  }

  const onRootKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (event.nativeEvent.isComposing) return
    if (event.key === 'Escape' && open) {
      event.preventDefault()
      // Escape backs out of a drilled pane first, then closes.
      if (pane.kind === 'detail' || (pane.kind !== 'root' && currentChoice !== undefined)) back(pane)
      else close(true)
      return
    }
    if (!open) return
    if (pane.kind === 'detail' && event.key === 'Tab') {
      event.preventDefault()
      close(true)
      return
    }
    if (pane.kind === 'model' && showSearch && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
      event.preventDefault()
      if (!busy && visibleModels.length > 0) {
        const direction = event.key === 'ArrowDown' ? 1 : -1
        setHighlightedIndex((activeModelIndex + direction + visibleModels.length) % visibleModels.length)
        searchRef.current?.focus()
      }
      return
    }
    // The search field is the model pane's only text input.
    if (pane.kind === 'model' && showSearch && event.target === searchRef.current
      && (event.key === 'Enter' || (event.key === 'Tab' && !event.shiftKey))) {
      if (event.key === 'Tab' && visibleModels.length === 0) return
      event.preventDefault()
      const highlighted = visibleModels[activeModelIndex]
      if (!busy && highlighted !== undefined) choose(highlighted)
      return
    }
    // Tab settles like Enter and Shift+Tab leaves like Escape, so the menu's
    // keys mean what they mean in the composer. Both are consumed: the card
    // keeps the browser's focus traversal out while it is open.
    if (event.key === 'Tab') {
      if (event.shiftKey) {
        event.preventDefault()
        if (pane.kind !== 'root' && currentChoice !== undefined) back(pane)
        else close(true)
        return
      }
      // Settling activates the row the keyboard is on; with focus still on the
      // trigger, Tab enters the menu at the value in use instead. Any other
      // control inside the card (a retry button) keeps the browser's traversal,
      // so the keystroke stays unconsumed there.
      const focused = document.activeElement
      // The slider handles Tab to confirm a preview. Without a preview, traverse instead of clearing.
      if (focused?.hasAttribute('data-effort-slider')) {
        event.preventDefault()
        moveFocus(1)
        return
      }
      const rows = Array.from(menuRef.current?.querySelectorAll<HTMLButtonElement>(
        'button[role="menuitem"]:not([disabled]), button[role="menuitemradio"]:not([disabled]), button[role="switch"]:not([disabled])',
      ) ?? [])
      const row = rows.find(item => item === focused)
      if (row !== undefined) {
        event.preventDefault()
        row.click()
        return
      }
      if (focused !== triggerRef.current) return
      event.preventDefault()
      if (pane.kind === 'model' && showSearch) {
        setHighlightedIndex(null)
        searchRef.current?.focus()
        return
      }
      const checked = menuRef.current?.querySelector<HTMLElement>('[role="menuitemradio"][aria-checked="true"]:not([disabled])')
      const slider = menuRef.current?.querySelector<HTMLElement>('[data-effort-slider][tabindex="0"]:not([aria-valuenow="0"])')
      ;(slider ?? checked ?? rows.find(item => !item.disabled))?.focus()
      return
    }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      moveFocus(event.key === 'ArrowDown' ? 1 : -1)
    }
  }

  const onBlur = (event: FocusEvent<HTMLDivElement>): void => {
    // A captured pointer can briefly transfer focus to the document.
    if (event.relatedTarget === null && menuRef.current?.querySelector('[data-dragging]')) return
    // Clicking explanation text can clear focus without leaving its page.
    if (pane.kind === 'detail' && event.relatedTarget === null) return
    if (rootRef.current?.contains(event.relatedTarget) === true
      || menuRef.current?.contains(event.relatedTarget) === true) return
    close()
  }

  const settleSelection = (result: Awaited<ReturnType<ModelSelectInjected['select']>>, animatedCard: HTMLElement | null): void => {
    if (result === undefined) return
    if (result.ok) {
      // Commit immediately. Let the slide into or out of the switch finish
      // before dismissing this card, but never close a newly opened card.
      if (animatedCard) {
        if (menuRef.current !== animatedCard) return
        cancelClose()
        closeTimer.current = window.setTimeout(() => {
          closeTimer.current = undefined
          if (menuRef.current === animatedCard && document.activeElement === triggerRef.current) closeAfterSelection()
        }, EFFORT_TRANSITION_MS)
      } else if (rootRef.current !== null) closeAfterSelection()
      return
    }
    const { error } = result
    toastSeq.current += 1
    setToast({
      seq: toastSeq.current,
      text: error.code === 'session/writer-held'
        ? t('error.sessionInUse')
        : t('error.action', { message: `${error.code}: ${error.message}` }),
    })
  }

  const submit = (selection: ModelSelection): void => {
    lastActionRef.current = 'select'
    // Disabled option rows cannot retain focus while a selection is pending.
    setSelectionFocus(true)
    triggerRef.current?.focus()
    const animate = prismRoot && state.current?.model === selection.model && state.current.provider === selection.provider
      && [effectiveEffort, selection.reasoningEffort].some(level => level === 'persistent' || level === 'ultra')
      && window.matchMedia?.('(prefers-reduced-motion: no-preference)').matches
    const animatedCard = animate ? menuRef.current : null
    void select(selection).then(result => { settleSelection(result, animatedCard) })
  }

  const choose = (selection: ModelSelection): void => {
    if (!staleEffort && state.current?.provider === selection.provider && state.current.model === selection.model) {
      closeAfterSelection()
      return
    }
    submit(selection)
  }

  const chooseEffort = (effort: string | undefined): void => {
    if (state.current === null) return
    if (effectiveEffort === effort) {
      closeAfterSelection()
      return
    }
    const selection: ModelSelection = {
      provider: state.current.provider,
      model: state.current.model,
      ...effort === undefined ? {} : { reasoningEffort: effort },
    }
    submit(selection)
  }

  const waiting = currentChoice === undefined && state.status === 'loading'
  const modelLabel = waiting
    ? t('trigger.loading')
    : currentChoice?.model.name
      ?? t('trigger.fallback')
  const showTeam = teamEnabled && !waiting
  const modelsIcon = <IconDataOutlineRegular size={16} />
  const triggerLabel = effortLabel === undefined ? modelLabel : `${modelLabel} · ${effortLabel}`
  const triggerDescription = showTeam ? `${triggerLabel} · ${t('trigger.team')}` : triggerLabel
  let triggerAria: string
  if (waiting) triggerAria = modelLabel
  else if (currentChoice === undefined) triggerAria = showTeam ? triggerDescription : t('trigger.selectAria')
  else if (showTeam || effortLabel === undefined) triggerAria = t('trigger.aria', { model: triggerDescription })
  else triggerAria = t('trigger.ariaEffort', { model: modelLabel, effort: effortLabel })
  const renderModelLabel = (
    provider: ModelLabelOwner['provider'], model: ModelLabelOwner['model'],
    placement: ModelLabelOwner['placement'], selected: boolean,
  ) => (
    <span data-provider-id={provider.id} data-model-id={model.id}>
      {renderSlot('conversation.input.model.label', {
        provider, model, placement, selected,
      }, {
        fallback: model.badge === undefined ? model.name : (
          <span className={css.badgedName}>
            {placement === 'trigger' ? <><Tag className={css.badge} tone={model.badge.tone}>{resolveText(model.badge.text)}</Tag>{' '}</> : null}
            <span className={css.badgedNameText}>{model.name}</span>
            {placement === 'trigger' ? null : <>{' '}<Tag className={css.badge} tone={model.badge.tone}>{resolveText(model.badge.text)}</Tag></>}
          </span>
        ),
      })}
    </span>
  )
  let itemIndex = 0
  let modelIndex = 0
  const itemRef = () => {
    const at = itemIndex++
    return (node: HTMLButtonElement | null) => { itemRefs.current[at] = node }
  }
  const rootOptions = open && pane.kind === 'root' && renderSlot('conversation.input.model.options', {
    ...controls, openPane: (pane) => { drill({ kind: 'detail', pane }) },
  })

  return (
    <div
      ref={rootRef}
      className={css.root}
      onPointerDownCapture={cancelClose}
      onKeyDownCapture={cancelClose}
      onKeyDown={onRootKeyDown}
      onBlur={onBlur}
      onMouseDown={(event) => {
        // WebKit blurs a focused row before click unless the button's mousedown
        // keeps focus. Pressing non-focusable card content (a provider heading,
        // padding, status text) would move focus to the body and close the card
        // through onBlur; other focusable controls, which plugin options may
        // render, keep their default focus, and a detail pane keeps the default
        // so its prose stays selectable.
        // A text target has no `closest`, so it matches neither test.
        const target = event.target as Partial<Element>
        if (target.closest?.('button') != null
          || (pane.kind !== 'detail' && menuRef.current?.contains(event.target as Node) === true
            && target.closest?.('a[href], input, select, textarea, [role="button"], [contenteditable], [tabindex]') === null)
        ) event.preventDefault()
      }}
    >
      <button
        ref={triggerRef}
        type="button"
        className={clsx(css.trigger, showTeam && css.teamMode)}
        style={anchorStyle}
        aria-label={triggerAria}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? `${id}-menu` : undefined}
        title={isPrism ? `${t('trigger.effort')}  Ctrl+Shift+M` : triggerDescription}
        data-prism-model-trigger={isPrism ? '' : undefined}
        aria-keyshortcuts={isPrism ? 'Control+Shift+M' : undefined}
        aria-busy={busy}
        data-selection-focus={selectionFocus ? '' : undefined}
        onBlur={() => { setSelectionFocus(false) }}
        disabled={locked}
        onClick={() => {
          if (open) {
            close(true)
          } else {
            show()
          }
        }}
      >
        <span className={css.triggerIcon}>
          {showTeam
            ? renderSlot('conversation.input.model.teamIcon', { size: 16 }, { fallback: modelsIcon })
            : modelsIcon}
        </span>
        <span className={css.triggerLabel}>
          {currentChoice === undefined ? modelLabel : renderModelLabel(currentChoice.group.provider, currentChoice.model, 'trigger', true)}
        </span>
        {showTeam && <span className={css.teamIcon}>{renderSlot('conversation.input.model.teamIcon', { size: 14 })}</span>}
        {effortLabel !== undefined && <span className={css.triggerCaption}>{effortLabel}</span>}
        {busy
          ? <StateDot state="ongoing" />
          : <IconChevronDownOutlineRegular className={clsx(css.chevron, open && css.chevronOpen)} />}
      </button>

      {/* Portaled to the application document's body so the sidebar and
          column overflow clips cannot crop the card; synthetic events still
          bubble through this React subtree, keeping onKeyDown/onBlur live. */}
      {open && <Portal>
        <MenuSurface
          ref={menuRef}
          data-model-menu=""
          tabIndex={pane.kind === 'detail' ? -1 : undefined}
          id={`${id}-menu`}
          className={clsx(css.menu, (pane.kind === 'root' || pane.kind === 'detail') && css.settingsMenu, prismRoot && css.prismMenu)}
          style={anchorStyle}
          // A detail pane holds plugin controls and prose, not menu items.
          role={pane.kind === 'model' || pane.kind === 'detail' ? 'group' : 'menu'}
          aria-label={pane.kind === 'detail' ? pane.pane.title : t('menu.aria')}
          aria-busy={state.status === 'loading' || busy}
        >
          {prismRoot && (
            <div className={clsx(css.groups, css.prismPanel, 'scrollable')}>
              <button
                ref={itemRef()}
                type="button"
                role="menuitem"
                className={css.prismModel}
                title={currentChoice.model.id}
                aria-label={t('trigger.aria', { model: currentChoice.model.id })}
                onClick={() => { drill(MODEL_PANE) }}
              >
                <span className={css.route}>
                  {renderModelLabel(currentChoice.group.provider, currentChoice.model, 'menu', true)}
                  {currentChoice.model.name !== currentChoice.model.id && (
                    <span className={css.hint}>{currentChoice.model.id}</span>
                  )}
                </span>
                <IconChevronRightOutlineRegular className={css.cellChevron} />
              </button>
              {state.error !== null && lastActionRef.current === 'load' && (
                <div className={css.error}>
                  <span>{t('error.action', { message: state.error })}</span>
                  <button type="button" className={css.retry} onClick={reload}>{t('action.reload')}</button>
                </div>
              )}
              <PrismEffort
                key={JSON.stringify([currentChoice.group.id, currentChoice.model.id, supportsPersistent, effortChoices.map(level => level.key)])}
                levels={effortChoices}
                effort={effectiveEffort}
                value={scaleValue}
                stale={staleEffort}
                supportsPersistent={supportsPersistent}
                pending={pendingHere ? pending.reasoningEffort : undefined}
                disabled={controls.locked}
                choose={chooseEffort}
                t={t}
              />
              <div className={css.pluginOptions}>{rootOptions}</div>
            </div>
          )}
          {pane.kind === 'root' && !prismRoot && (
            <>
              <button ref={itemRef()} type="button" role="menuitem" className={css.cell} onClick={() => { drill(MODEL_PANE) }}>
                <span className={css.cellLabel}>{t('menu.model')}</span>
                <span className={css.cellValue}>
                  {currentChoice === undefined ? modelLabel : renderModelLabel(currentChoice.group.provider, currentChoice.model, 'menu', true)}
                </span>
                <IconChevronRightOutlineRegular className={css.cellChevron} />
              </button>
              {reasoning !== undefined && (
                <button
                  ref={itemRef()}
                  type="button"
                  role="menuitem"
                  className={css.cell}
                  onClick={() => { drill({ kind: 'effort' }) }}
                >
                  <span className={css.cellLabel}>{t('menu.effort')}</span>
                  <span className={css.cellValue}>{effortLabel}</span>
                  <IconChevronRightOutlineRegular className={css.cellChevron} />
                </button>
              )}
              {rootOptions}
            </>
          )}

          {pane.kind === 'model' && (
            <>
              {showSearch && <div className={css.searchRow}>
                <Input
                  ref={searchRef}
                  className={clsx(css.search, query !== '' && css.searchWithQuery)}
                  type="text"
                  role="searchbox"
                  aria-label={t('search.placeholder')}
                  aria-controls={`${id}-models`}
                  aria-activedescendant={activeModelIndex < 0 ? undefined : `${id}-model-${activeModelIndex}`}
                  placeholder={t('search.placeholder')}
                  value={query}
                  readOnly={busy}
                  onChange={updateQuery}
                />
                {query !== '' && (
                  <button
                    type="button"
                    className={css.searchClear}
                    aria-label={t('search.clear')}
                    disabled={busy}
                    onClick={() => {
                      changeQuery('')
                      searchRef.current?.focus()
                    }}
                  >
                    <IconCloseFillRegular />
                  </button>
                )}
              </div>}
              {state.status === 'loading' && (
                <div className={css.status}>{t('status.loading')}</div>
              )}
              {state.error !== null && lastActionRef.current === 'load' && (
                <div className={css.error}>
                  <span>{t('error.action', { message: state.error })}</span>
                  <button type="button" className={css.retry} onClick={reload}>{t('retry')}</button>
                </div>
              )}
              {state.failures.map(failure => (
                <div className={css.warning} key={failure.id}>
                  <span>{t('warning.groupLoad', { name: failure.id === 'deepseek-account' ? t('provider.account') : failure.name, message: failure.message })}</span>
                  <button type="button" className={css.retry} onClick={reload}>{t('retry')}</button>
                </div>
              ))}
              <div
                ref={groupsRef}
                id={`${id}-models`}
                className={clsx(css.groups, 'scrollable')}
                role="menu"
                aria-label={t('menu.model')}
                hidden={filteredGroups.length === 0}
              >
                {filteredGroups.map((group) => {
                  return (
                    <MenuGroup key={group.id} label={group.provider.name}>
                      {group.models.map((model) => {
                        const index = modelIndex++
                        const selected = state.current?.provider === group.id && state.current.model === model.id
                        return (
                          <button
                            ref={itemRef()}
                            type="button"
                            role="menuitemradio"
                            aria-checked={selected}
                            id={`${id}-model-${index}`}
                            tabIndex={showSearch ? -1 : 0}
                            onFocus={() => { setHighlightedIndex(index) }}
                            data-highlighted={index === activeModelIndex ? '' : undefined}
                            className={clsx(
                              css.option, css.modelOption, selected && css.selected, index === activeModelIndex && css.optionActive,
                            )}
                            onMouseMove={busy || index === activeModelIndex ? undefined : () => {
                              if (showSearch) setHighlightedIndex(index)
                              else itemRefs.current[index]?.focus()
                            }}
                            key={model.id}
                            title={model.name}
                            disabled={busy}
                            onClick={() => { choose({ provider: group.id, model: model.id }) }}
                          >
                            <span className={css.optionCopy}>
                              <span className={css.modelName}>{renderModelLabel(group.provider, model, 'option', selected)}</span>
                            </span>
                            <span className={css.check}>
                              {pending?.provider === group.id && pending.model === model.id
                                ? <StateDot state="ongoing" />
                                : selected ? <IconCheckOutlineRegular /> : null}
                            </span>
                          </button>
                        )
                      })}
                    </MenuGroup>
                  )
                })}
              </div>
              {state.status === 'ready' && filteredGroups.length === 0 && (
                <div className={css.empty} role="status">{t(choices.length === 0 ? 'empty.models' : 'search.empty')}</div>
              )}
            </>
          )}

          {pane.kind === 'effort' && (
            <>
              {state.error !== null && lastActionRef.current === 'load' && (
                <div className={css.error}>
                  <span>{t('error.action', { message: state.error })}</span>
                  <button type="button" className={css.retry} onClick={reload}>{t('action.reload')}</button>
                </div>
              )}
              <div className={clsx(css.groups, 'scrollable')}>
                {effortChoices.length === 0
                  ? <div className={css.empty}>{t('empty.efforts')}</div>
                  : effortChoices.map(level => (
                    <button
                      ref={itemRef()}
                      type="button"
                      role="menuitemradio"
                      aria-checked={effectiveEffort === level.effort}
                      className={clsx(css.option, effectiveEffort === level.effort && css.selected)}
                      key={level.key}
                      disabled={busy}
                      onClick={() => { chooseEffort(level.effort) }}
                    >
                      <span className={css.optionCopy}>
                        <span className={css.modelName}>{level.label}</span>
                      </span>
                      <span className={css.check}>
                        {pendingHere && pending.reasoningEffort === level.effort
                          ? <StateDot state="ongoing" />
                          : effectiveEffort === level.effort ? <IconCheckOutlineRegular /> : null}
                      </span>
                    </button>
                  ))}
              </div>
            </>
          )}
          {pane.kind === 'detail' && (
            <div className={clsx(css.groups, 'scrollable')}>
              {renderSlot('conversation.input.model.pane', controls, { entryKey: pane.pane.key })}
            </div>
          )}
        </MenuSurface>
      </Portal>}
      {toast !== null && (
        <Toast
          key={toast.seq}
          text={toast.text}
          icon={<IconWarningOutlineRegular />}
          anchor={rootRef.current?.closest<HTMLElement>('[data-composer-card]') ?? null}
          onDone={dismissToast}
        />
      )}
    </div>
  )
}
