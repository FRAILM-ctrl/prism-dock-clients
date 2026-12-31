/** Stable releases preserve the installed application, account and updater identities. */
export const productIdentity={name:'Prism Dock',packageName:'@prism-dock/desktop',appId:'com.shenqivip.prismdock.harness',scheme:'prism-dock',directory:'Prism Dock Harness',updaterCache:'prism-dock-harness-updater',commandNamespace:'PrismDock',apiCompatibilityVersion:'0.3.3'}

/** Preserve each language's word order and the upstream dictionary on locale changes.
 * @param {object} locale Native shell locale.
 * @returns {object} Localized messages for the Prism Dock distribution.
 */
export function productLocale(locale) {
  const original = locale.messages.aboutProduct
  const messages = Object.fromEntries(Object.entries(locale.messages).map(([key, text]) =>
    [key, text.replaceAll(original, productIdentity.name)]))
  return { ...locale, messages }
}
