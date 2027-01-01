/** Prism Dock places the bundled Remote controls beside the account in General settings. */
import { createElement as h, Fragment } from 'react'

const footer = 'sidebar.footer.action'
const item = 'settings.general.group.prism-dock.item'

// Route the winning package, including late installs and replacements. Keep a failed
// cell at its original destination so the renderer can still show the plugin error.
function footerPlacement(slots) {
  let version = -1, placement
  return {
    subscribe: listener => slots.subscribe(footer, listener),
    getSnapshot() {
      const next = slots.getVersion(footer)
      if (next === version) return placement
      const actions = new Map(slots.entriesOfSlot(footer).map(entry => [entry.options.id, entry]))
      for (const entry of slots.entries(footer)) {
        if (!actions.has(entry.options.id)) actions.set(entry.options.id, entry)
      }
      const sidebar = [], settings = []
      for (const entry of [...actions.values()].sort((a, b) => (a.options.order ?? 0) - (b.options.order ?? 0))) {
        const target = entry.module === 'ds-harness-remote' ? settings : sidebar
        target.push(entry.options.id)
      }
      placement = { sidebar, settings }
      version = next
      return placement
    },
  }
}

function SidebarActions({ usePlacement, wide, renderFactorySlot }) {
  return usePlacement(value => value.sidebar).map(id =>
    h(Fragment, { key: id }, renderFactorySlot('sidebar.footer.actions', { id, wide })))
}

function RemoteActions({ usePlacement, renderFactorySlot }) {
  return usePlacement(value => value.settings).map(id =>
    h('div', { key: id, className: 'mah-remote-settings' },
      renderFactorySlot('sidebar.footer.actions', { id, wide: true })))
}

function PrismGroup({ renderSlot }) {
  return renderSlot(item, {})
}

/**
 * @param {object} slots - Product plugin's slot registry.
 * @param {string} locale - Account dictionary namespace.
 * @param {Function} Account - The native account menu and its status messages.
 */
export function installSettingsFooter(slots, locale, Account) {
  const placement = footerPlacement(slots)
  const inject = () => ({ hooks: { placement } })
  slots.inject('settings.trigger', () => slots.inject('settings.general.group', () => slots.register({
    name: 'settings.general.group', id: 'prism-dock', label: 'Prism Dock', order: 5,
    children: { [item]: { kind: 'list', scope: 'root' } },
  }, PrismGroup)))
  slots.inject(item, () => slots.register({ name: item, id: 'myarthub-account', locale }, Account))
  // Without a settings destination the sidebar retains its normal, unfiltered list.
  slots.inject(item, () => slots.inject('sidebar.footer.layout', function* () {
    yield slots.register({ name: item, id: 'prism-remote', order: 10, inject }, RemoteActions)
    yield slots.register({ name: 'sidebar.footer.layout', inject }, SidebarActions)
  }))
}
