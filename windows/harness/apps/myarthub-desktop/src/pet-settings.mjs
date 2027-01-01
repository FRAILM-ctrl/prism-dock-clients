import { createElement as h, useState } from 'react'
import { Switch } from '@deepseek-ai/dsh-client-ui-primitives'

export const petCopy = {
  zh:{
    'pet.title':'桌面宠物','pet.import':'导入角色包','pet.recall':'找回桌宠',
    'pet.hint':'右键或长按桌宠即可调整形象、动作、位置和大小。',
    'pet.docked':'回到会话后，在输入框上方右键或长按桌宠即可调整。',
    'pet.files':'选择蓝色大肥鱼的 DSH 角色包，多选 ZIP 可合并去重。也支持 pet.json 或单张 PNG。仅保存在本机。',
  },
  en:{
    'pet.title':'Desktop companion','pet.import':'Import pack','pet.recall':'Locate',
    'pet.hint':'Right-click or hold the companion to change its look, actions, position and size.',
    'pet.docked':'In a chat, right-click or hold the companion above the composer to adjust it.',
    'pet.files':'Choose Blue Fat Fish DSH packs. Select multiple ZIPs to merge actions, or one pet.json or PNG. Local only.',
  },
}

/** Setup and recovery only. Everyday controls belong to the companion itself. */
export function PetSettings({t,pet,apply}) {
  const [busy,pending]=useState(false)
  const [error,warn]=useState('')
  if (!pet) return null
  async function change(command,value) {
    if (busy) return
    pending(true)
    warn('')
    try { await apply(command,value) }
    catch (err) { warn(err.message.replace(/^Error invoking remote method [^:]+:[^']*': Error: /,'')) }
    finally { pending(false) }
  }
  const button=(key,command)=>h('button',{type:'button',disabled:busy,
    onClick:()=>void change(command)},t('pet.'+key))
  const setup=!pet.installed || (!pet.enabled && pet.warning)
  const docked=pet.mode==='composer'
  return h('div',{className:'mah-pet-settings'},
    h('div',{className:'mah-pet-row'},
      h('div',null,h('strong',null,t('pet.title')),
        h('p',null,t(setup?'pet.files':docked?'pet.docked':'pet.hint'))),
      h('div',{className:'mah-pet-options'},
        setup?button('import','import'):pet.enabled && !docked && button('recall','recall'),
        !setup && h(Switch,{checked:!!pet.enabled,label:t('pet.title'),disabled:busy,
          onChange:value=>{void change('enabled',value)}}))),
    (error || pet.warning) ? h('p',{role:'alert'},error || pet.warning) : null)
}
