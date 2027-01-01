/** Footer actions keep their own locale, injected props and lifecycle in every placement. */
import type { FactoryComponentPropsOf } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from './contract/slots.ts'

/**
 * @param props - Available width mode and optional action id.
 * @returns All actions in registry order or the requested action.
 */
export function FooterActions({ id, wide, renderSlot }: FactoryComponentPropsOf<'sidebar.footer.actions'>) {
  return renderSlot('sidebar.footer.action', { wide }, id === undefined ? {} : { only: id })
}
