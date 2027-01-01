import { createElement as h, useState } from 'react'
import { Switch, Toast } from '@deepseek-ai/dsh-client-ui-primitives'

export const activityCopy = {
  zh: {
    'points.title': '客户端积分', 'points.balance': '可用积分', 'points.loading': '正在同步积分…',
    'points.hint': '每天登录自动签到，领取 200 积分。每笔有效 30 天，仅限 Windows 网站授权账号使用。',
    'points.checked': '已签到', 'points.retry': '重试签到', 'points.claim': '签到', 'points.refresh': '刷新余额',
    'points.offline': '暂时无法确认积分，请稍后重试。', 'points.expiry': '积分到期（北京时间）',
    'points.received': '今日签到 +200 积分 · 在设置中查看余额',
    'stats.title': '匿名安装统计',
    'stats.hint': '帮助了解版本使用情况。开启后，工作区可见时最多每 4 小时发送一次随机安装标识的摘要、版本和平台。不包含账号、密钥或聊天。可随时关闭。',
    'stats.error': '设置未能保存，请检查本机存储后重试。',
  },
  en: {
    'points.title': 'Client points', 'points.balance': 'Available', 'points.loading': 'Syncing points…',
    'points.hint': 'Earn 200 points on daily sign-in. Valid for 30 days each. Only for website accounts authorized on Windows.',
    'points.checked': 'Checked in', 'points.retry': 'Retry check-in', 'points.claim': 'Check in', 'points.refresh': 'Refresh balance',
    'points.offline': 'Points could not be verified. Please try again later.', 'points.expiry': 'points expire (Beijing time)',
    'points.received': 'Daily check-in: +200 points · See Settings for your balance',
    'stats.title': 'Anonymous installation statistics',
    'stats.hint': 'Help measure version adoption. When enabled and visible, the workspace sends a random installation digest, version and platform at most every four hours. No accounts, keys or chats. Turn it off at any time.',
    'stats.error': 'Could not save this setting. Check local storage and try again.',
  },
}

const pointsFormat = new Intl.NumberFormat('en-US', { maximumFractionDigits: 3 })
function beijingTime(seconds) {
  return new Date((seconds + 8 * 3600) * 1000).toISOString().slice(0, 16).replace('T', ' ')
}

export function CheckinNotice({ points, t }) {
  const [seen, dismiss] = useState()
  if (!points?.awarded || points.day === seen) return null
  return h(Toast, { key: points.day, text: t('points.received'), tone: 'success', onDone: () => dismiss(points.day) })
}

function Points({ points, refresh, t }) {
  const [error, warn] = useState(false)
  const ready = points.status === 'ready'
  const busy = points.status === 'idle' || points.status === 'loading'
  let action = 'points.refresh'
  if (ready && !points.claimed) action = 'points.claim'
  if (points.retryClaim) action = 'points.retry'
  async function sync() {
    warn(false)
    try { await refresh() } catch { warn(true) }
  }
  return h('section', { className: 'pd-benefit', 'aria-label': t('points.title') },
    h('div', { className: 'pd-benefit-row' },
      h('strong', null, t('points.title')),
      ready && points.claimed && h('small', null, points.day + ' · ' + t('points.checked'))),
    h('p', null, t('points.hint')),
    h('div', { className: 'pd-benefit-row pd-balance', 'aria-live': 'polite' },
      ready && !error && h('div', null,
        h('span', null, t('points.balance')),
        h('b', null, pointsFormat.format(points.balance)),
        points.expiring > 0 && h('p', null,
          pointsFormat.format(points.expiring) + ' ' + t('points.expiry') + ' · ' + beijingTime(points.expiresAt))),
      busy && h('span', null, t('points.loading')),
      (error || points.status === 'unavailable') && h('span', null, t('points.offline')),
      h('button', { type: 'button', disabled: busy, onClick: sync }, t(action))))
}

export function ActivitySettings({ points, enabled, api, t }) {
  const [busy, setBusy] = useState(false)
  const [error, warn] = useState(false)
  async function change(next) {
    if (busy) return
    setBusy(true)
    warn(false)
    try { await api.setInstallationStatistics(next) } catch { warn(true) }
    finally { setBusy(false) }
  }
  return h('div', { className: 'pd-activity' },
    points && h(Points, { points, refresh: api.refreshPoints, t }),
    h('div', { className: 'pd-benefit-row' },
      h('div', null, h('strong', null, t('stats.title')), h('p', null, t('stats.hint')),
        error && h('p', { role: 'alert' }, t('stats.error'))),
      h(Switch, { label: t('stats.title'), checked: enabled, disabled: busy, onChange: change })))
}
