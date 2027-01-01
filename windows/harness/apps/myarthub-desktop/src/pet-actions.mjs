// A single vocabulary for grid rows, numbered PNG sequences and WebM actions.
// Only asset identifiers cross the sandbox boundary, never plugin code or paths.
const frameNames = new Map(Object.entries({
  idle:'idle', think:'running', wave:'waving', happy:'jumping', cry:'failed', wait:'waiting',
  swim:'swim', drag:'drag', dance:'dance', blush:'blush', music:'music', angry:'angry',
  sleep:'sleep', eat:'eat', stretch:'stretch', surprise:'surprise',
}))
const clipNames = new Map(Object.entries({
  '待机呼吸休闲':'idle', '工作状态-忙碌点按':'running', '工作状态-思考冒泡':'review',
  '工作状态-原地踱步张望':'waiting', '工作状态-雀跃庆祝':'jumping',
  '工作状态-垂头叹气冒汗':'failed', '点击回应-元气挥手':'waving',
  '被鼠标拖拽悬空反馈':'drag', '原地左转奔跑':'running-left', '开心小跑':'running-right',
  '超大伸懒腰':'stretch', '睡觉-循环':'sleep', '轻快摇摆舞':'dance',
  '被吓一跳':'surprise', '点击回应-傲娇生气':'angry', '点击回应-害羞惊讶':'blush',
}))
const labels = new Map(Object.entries({
  idle:['待机','Idle'], running:['工作','Work'], review:['思考','Think'], waiting:['等待','Wait'],
  jumping:['庆祝','Celebrate'], waving:['挥手','Wave'], failed:['失落','Sad'],
  dance:['跳舞','Dance'], music:['唱歌','Sing'], swim:['游泳','Swim'], stretch:['伸懒腰','Stretch'],
  blush:['害羞','Blush'], angry:['生气','Grumpy'], sleep:['睡觉','Sleep'],
  eat:['干饭','Eat'], surprise:['惊讶','Surprise'], drag:['拖动','Drag'],
  'running-left':['向左','Move left'], 'running-right':['向右','Move right'],
}))

// ZIPs can include scripts, GIF previews, promotional images and sibling pets.
// Only two exact data directory layouts are eligible here.
export function actionEntry(path) {
  const frames=/(?:^|\/)assets\/pet\/([a-z_]+)_0\/([1-9]\d{0,2})\.png$/.exec(path)
  if (frames) {
    const [,name,number]=frames
    const seated=name==='sit' || name.startsWith('sit_')
    const base=name==='sit'?'idle':name.replace(/^sit_/,'')
    const key=frameNames.get(base)
    if (key) return {key:seated?'sit:'+key:key,index:Number(number)-1,kind:'frames',
      ms:['dance','happy','music'].includes(base) && !seated ? 83 : 125}
  }
  const clip=/(?:^|\/)assets\/webm\/([\p{Script=Han}\w·， -]{1,48})\.webm$/u.exec(path)
  if (clip) return {key:clipNames.get(clip[1]) ?? 'clip:'+clip[1],index:0,kind:'video'}
}

export function validPose(key) {
  return labels.has(key) || (key.startsWith('sit:') && labels.has(key.slice(4))) ||
    /^clip:[\p{Script=Han}\w·， -]{1,48}$/u.test(key)
}

export function menuActions(keys,en) {
  const main=[], extra=[]
  for (const key of keys) {
    if (key.startsWith('clip:')) extra.push({key,label:key.slice(5)})
    else if (labels.has(key) && !['drag','running-left','running-right'].includes(key)) {
      main.push({key,label:labels.get(key)[en?1:0]})
    }
  }
  return [...main,...extra]
}
