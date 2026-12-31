/** Neutral warm paper and ink follow the desktop light/dark/system setting. */
const paper = ['#f7f3e8', '#111110']
const sidebar = ['#eee8d9', '#191918']
const surface = ['#fdfaf1', '#201f1d']
const raised = ['#fffcf3', '#2c2b28']
const primary = ['#191915', '#f6f2e7']
const secondary = ['#56554d', '#c9c6ba']
const quiet = ['#6a685f', '#aca99e']
const border = ['#dcd7ca', '#383834']
const strong = ['#c6c0b2', '#51504b']
const selected = ['#e6e1d4', '#33332f']
const roles = {
  'alias-bg-base': paper, 'alias-bg-layer-3': raised, 'alias-bg-module-platform': sidebar,
  'alias-button-floating-fill': surface, 'alias-button-elevated-fill': surface,
  'alias-button-ghost-active-fill': selected, 'alias-button-ghost-active-hover': selected,
  'alias-button-info-fill': primary, 'alias-button-info-hover': secondary, 'alias-button-primary-hover': secondary,
  'alias-interactive-bg-hover-accent': selected, 'alias-interactive-bg-hover': selected, 'alias-interactive-bg-active': selected,
  'alias-bg-layer-1': surface, 'alias-bg-layer-2': raised, 'alias-bg-overlay': raised,
  'specific-sidebar-fill': sidebar, 'specific-sidebar-item-hover': selected,
  'specific-input-major': surface, 'specific-selector': paper,
  'alias-interactive-bg-hover-solid': selected, 'alias-button-floating-hover': selected,
  'alias-state-business-primary': primary, 'alias-state-business-tertiary': selected,
  'alias-bg-document-preview': paper, 'alias-bg-multi-select': selected,
  'alias-border-l1': border, 'alias-border-l2': strong,
  'alias-label-primary': primary, 'alias-label-secondary': secondary,
  'alias-label-tertiary': quiet, 'alias-label-caption': quiet,
  'alias-label-primary-inverted': paper, 'alias-label-primary-foreground': paper,
  'alias-label-on-color': paper, 'alias-brand-primary': primary,
  'alias-brand-primary-invert': paper, 'alias-brand-text': primary,
  'alias-button-primary-fill': primary, 'alias-label-primary-bluish': primary,
  'alias-brand-primary-new-colorprimary-new-color': primary,
}
export const brandTokens = Object.fromEntries(Object.entries(roles).map(([name, [light, dark]]) =>
  ['--dsw-' + name, { light, dark }]))
