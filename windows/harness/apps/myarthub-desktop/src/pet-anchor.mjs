const composer = '[data-composer-card]'
const foreground = '[aria-modal="true"], [data-shortcut-modal="settings"], dialog[open], [role="dialog"], [role="alertdialog"], [data-menu-popup], [role="menu"]'
const activePane = '[data-dockkit-pane-active="true"], [data-dockkit-float-active="true"]'
const content = '[data-conversation-region="chat"], [data-composer-input]'

function visible(element) {
  return !element.closest('[hidden], [inert], [aria-hidden="true"]')
    && element.checkVisibility({ opacityProperty: true, visibilityProperty: true, contentVisibilityAuto: true })
}

/** Only export card geometry in viewport CSS pixels. An unrelated layer at the edge owns that space. */
function measure(win, cards) {
  const { document: doc, innerWidth: viewWidth, innerHeight: viewHeight } = win
  for (const layer of doc.querySelectorAll(foreground)) if (visible(layer)) return null
  const shown = cards.filter(visible)
  const card = shown.find(node => node.contains(doc.activeElement))
    ?? shown.find(node => node.closest(activePane))
    ?? (shown.length === 1 ? shown[0] : null)
  if (!card) return null
  const { left: x, top: y, width, height } = card.getBoundingClientRect()
  if (![x, y, width, height, viewWidth, viewHeight].every(Number.isFinite)
      || width <= 0 || height <= 0 || x < 0 || y < 0 || x + width > viewWidth || y + height > viewHeight) return null
  const edge = y + Math.min(4, height / 2)
  for (const fraction of [0.15, 0.5, 0.85]) {
    if (!card.contains(doc.elementFromPoint(x + width * fraction, edge))) return null
  }
  if (!card.contains(doc.elementFromPoint(x + width / 2, y + height / 2))) return null
  return { x, y, width, height, viewWidth, viewHeight }
}

// The native overlay lives outside the page. CSS cannot anchor it to a moving composer.
function observe(win, api) {
  const doc = win.document
  const events = new win.AbortController()
  const { signal } = events
  let timer, last, suspended = false
  let cards = []

  async function publish(value) {
    const key = JSON.stringify(value)
    if (key === last) return
    last = key
    try {
      await api.desktopPet('anchor', value)
    } catch {
      // The bridge can close during teardown. Retry only on another layout change.
      if (last === key) last = undefined
    }
  }

  function hide() {
    suspended = true
    win.clearTimeout(timer)
    timer = undefined
    sizes.disconnect()
    cards = []
    void publish(null)
  }

  function refresh() {
    timer = undefined
    if (signal.aborted) return
    if (doc.hidden || !doc.hasFocus()) return hide()
    const next = [...doc.querySelectorAll(composer)]
    if (cards.length !== next.length || next.some((card, i) => cards[i] !== card)) {
      sizes.disconnect()
      cards = next
      for (const card of cards) sizes.observe(card)
    }
    void publish(measure(win, cards))
  }

  function schedule() {
    if (!signal.aborted && !suspended && timer === undefined) timer = win.setTimeout(refresh, 50)
  }

  function resume() {
    suspended = false
    schedule()
  }

  const sizes = new win.ResizeObserver(schedule)
  const changes = new win.MutationObserver(records => {
    if (records.some(record => !record.target.closest?.(content))) schedule()
  })
  changes.observe(doc.documentElement, {
    subtree: true, childList: true,
    attributeFilter: ['hidden', 'inert', 'aria-hidden', 'aria-modal', 'data-shortcut-modal', 'open', 'role', 'class', 'style',
      'data-composer-card', 'data-menu-popup', 'data-dockkit-pane-active', 'data-dockkit-float-active'],
  })
  // Sibling reflow can move the card without resizing it or dispatching a scroll event.
  let shifts
  if (win.PerformanceObserver?.supportedEntryTypes?.includes('layout-shift')) {
    shifts = new win.PerformanceObserver(schedule)
    shifts.observe({ type: 'layout-shift' })
  }
  win.addEventListener('resize', schedule, { signal })
  for (const name of ['focus', 'pageshow']) win.addEventListener(name, resume, { signal })
  for (const name of ['blur', 'pagehide']) win.addEventListener(name, hide, { signal })
  for (const name of ['scroll', 'focusin', 'transitionend', 'animationend']) {
    doc.addEventListener(name, schedule, { signal, capture: true, passive: true })
  }
  doc.addEventListener('visibilitychange', () => doc.hidden ? hide() : resume(), { signal })
  schedule()
  return () => {
    events.abort()
    changes.disconnect()
    shifts?.disconnect()
    hide()
  }
}

/**
 * Follow the same native snapshots as the product UI, independently of which composer is mounted.
 * @param {Window} win Workspace window.
 * @param {object} api Optional desktop bridge.
 * @param {Set} listeners Native snapshot subscribers.
 * @param {Function} readPet Read just the current pet preferences.
 * @returns {Function|undefined} Plugin cleanup when the bridge supports anchoring.
 */
export function installPetAnchor(win, api, listeners, readPet) {
  if (typeof api?.desktopPet !== 'function') return
  let stop
  const sync = () => {
    const pet = readPet()
    if (pet?.enabled === true && pet.mode === 'composer') {
      stop ??= observe(win, api)
    } else if (stop) {
      const release = stop
      stop = undefined
      release()
    }
  }
  listeners.add(sync)
  sync()
  return () => { listeners.delete(sync); stop?.() }
}
