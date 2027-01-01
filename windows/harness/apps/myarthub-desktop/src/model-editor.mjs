/** The editor only sees declarative, account-local model data. */
export async function showModelEditor(api) {
  if (document.querySelector('#mah-model-editor')) return
  const initial = await api.modelConfig('read')
  const dialog = document.createElement('dialog')
  dialog.id = 'mah-model-editor'
  dialog.innerHTML = `<form method="dialog"><header><div><strong>模型配置</strong><small></small></div><button aria-label="关闭" value="close">×</button></header></form>
  <p>修改仅保存在本机当前账号。用 hidden 隐藏模型，在 capabilities 中设置 tools（工具调用）、vision（图片输入）、audio（音频）、video（视频）、persistent（持续模式）。Persistent 最长可运行 24 小时，可能增加费用。</p>
  <nav><button data-do="format">格式化</button><button data-do="validate">校验</button><button data-do="import">导入 JSON</button><button data-do="export">导出 JSON</button><input hidden type="file" accept=".json,application/json"><button data-do="restore">恢复官方配置</button></nav>
  <textarea aria-label="模型配置 JSON" spellcheck="false" wrap="off"></textarea>
  <footer><output aria-live="polite"></output><button data-do="save">保存并应用</button></footer>`
  const editor=dialog.querySelector('textarea'), status=dialog.querySelector('output'), file=dialog.querySelector('input')
  let original, pending=false, restoring=false
  function result(msg,error=false){status.textContent=msg;status.classList.toggle('failure',error)}
  function render(data){
    editor.value=original=JSON.stringify(data.content,null,2)
    dialog.querySelector('small').textContent='官方版本 '+data.version+(data.custom?'  ·  已自定义':'  ·  跟随官方')
    result(data.conflict?'配置冲突，保留本地版本，请检查后保存':data.content.models.length+' 个模型',!!data.conflict)
  }
  render(initial)
  const reset=()=>{restoring=false;dialog.querySelector('[data-do=restore]').textContent='恢复官方配置'}
  editor.oninput=()=>{ reset();result('有尚未保存的修改') }
  dialog.onclose=()=>dialog.remove()
  file.onchange=async()=>{
    try {
      const selected=file.files[0]
      if(!selected)return
      if(selected.size>2097152)throw Error('文件超过 2 MiB')
      editor.value=JSON.stringify(JSON.parse(await selected.text()),null,2)
      editor.oninput()
    } catch(e){result(e.message,true)} finally {file.value=''}
  }
  dialog.onclick=async e=>{
    const action=e.target.dataset.do
    if(!action || pending)return
    if(action!=='restore')reset()
    try {
      if(action==='import')return file.click()
      if(action==='format'){editor.value=JSON.stringify(JSON.parse(editor.value),null,2);return result('已格式化')}
      if(action==='export'){
        const link=document.createElement('a')
        link.href=URL.createObjectURL(new Blob([JSON.stringify(JSON.parse(editor.value),null,2)],{type:'application/json'}))
        link.download='Prism Dock-models.json';link.click();setTimeout(()=>URL.revokeObjectURL(link.href),30000);return
      }
      if(action==='restore'&&!restoring){restoring=true; e.target.textContent='确认恢复';return result('将清除当前账号的模型修改，请再次点击确认')}
      pending=true;editor.readOnly=true
      const data=await api.modelConfig(action,editor.value,initial.version)
      if(action==='validate')return result('配置格式正确，模型能力以实际调用为准')
      render(data);reset();result(action==='save'?'已保存，后续请求将使用新配置':'已恢复官方配置')
    } catch(err){
      const text=err.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/,'')
      let message=text
      try {
        message = JSON.parse(text).map(issue => [issue.path?.join('.'),issue.message].filter(Boolean).join(' · ')).join('\n') || text
      } catch (_plainMessage) { /* A transport error is plain text rather than a list of validation issues. */ }
      result(message,true)
    } finally {pending=false;editor.readOnly=false}
  }
  document.body.append(dialog);dialog.showModal()
}
