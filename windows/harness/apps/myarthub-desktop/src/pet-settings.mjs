import { createElement as h, useId, useState } from 'react'
import { Switch } from '@deepseek-ai/dsh-client-ui-primitives'

export const petCopy = {
  zh:{
    'pet.title':'桌面宠物','pet.recall':'找回桌宠',
    'pet.hint':'右键或长按桌宠，可更换形象、播放动作或调整位置和大小。',
    'pet.docked':'回到会话后，在输入框上方右键或长按桌宠即可调整。',
    'pet.error':'无法更新桌宠设置，请重试',
  },
  en:{
    'pet.title':'Desktop companion','pet.recall':'Locate',
    'pet.hint':'Right-click or hold the companion to change its look, actions, position or size.',
    'pet.docked':'In a chat, right-click or hold the companion above the composer to adjust it.',
    'pet.error':'Could not update the companion settings. Try again.',
  },
}

/** Visibility and recovery only. Character changes stay on the companion. */
export function PetSettings({t,pet,apply}) {
  const hint=useId()
  const [busy,pending]=useState(false)
  const [failed,warn]=useState(false)
  if (!pet) return null
  async function change(command,value) {
    if (busy) return
    pending(true)
    warn(false)
    try { await apply(command,value) }
    catch (error) { warn(true) }
    finally { pending(false) }
  }
  const docked=pet.mode==='composer'
  const message=pet.warning || (failed && t('pet.error'))
  return h('div',{className:'mah-pet-settings','aria-busy':busy},
    h('div',{className:'mah-pet-row'},
      h('div',null,h('strong',null,t('pet.title')),
        h('p',{id:hint},t(docked?'pet.docked':'pet.hint'))),
      h('div',{className:'mah-pet-options'},
        pet.enabled && !docked && h('button',{type:'button',disabled:busy,
          onClick:()=>void change('recall')},t('pet.recall')),
        h(Switch,{checked:!!pet.enabled,label:t('pet.title'),describedBy:hint,disabled:busy || !apply,
          onChange:value=>{void change('enabled',value)}}))),
    message ? h('p',{role:'alert'},message) : null)
}
