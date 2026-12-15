const find = selector => document.querySelector(selector)
const video = find('video')
const seek = find('#seek')
const vote = find('#vote')
const choices = [...vote.children]
const jump = find('#jump')
const shot = find('#shot')
const speed = find('#speed')
// Answer windows come from the question data: voteStart up to (not including) revealAt.
const windows = quizData.questions.map(q => ({ start: q.voteStart, end: q.revealAt, quiz: q.type === 'quiz' }))
if (!programme.separateTracks) { find('#BGM')?.remove(); find('#SFX')?.remove() }
const fail = message => {
  find('#error').textContent = message
  find('#error').hidden = false
}
const manager = new AudioManager(video,[find('#BGM'),find('#SFX')],fail)
video.onerror = () => fail('找不到 '+programme.video+'，請把影片放在和 index.html 同一個資料夾。')
function stamp(t, precise=false) {
  const ms = Math.floor(t*1000+.0001)
  const main = String(Math.floor(ms/60000)).padStart(2,'0')+':'+String(Math.floor(ms/1000)%60).padStart(2,'0')
  return precise ? main+'.'+String(ms%1000).padStart(3,'0') : main
}
function selectVote(index) {
  choices.forEach((button,i) => button.setAttribute('aria-pressed',String(index===i)))
}
choices.forEach((button,i) => button.onclick = () => selectVote(i))
let currentWindow
function updateRate(t) {
  // Enter real time just before each countdown, including after a chapter seek.
  const timed = windows.some(e => t>=e.start-.55 && t<e.end)
  const rate = timed ? 1 : Number(speed.value)
  if (video.playbackRate!==rate) video.playbackRate=rate
  speed.title = timed ? '作答期間固定原速' : '播放速度'
}
function go(t) {
  manager.suspend()
  selectVote(-1)
  updateRate(t)
  video.currentTime = Math.min(programme.duration,Math.max(0,t))
}
function menu(control, entries) {
  for (const [t,label] of entries) control.add(new Option(stamp(t)+'  '+label,t))
  control.onchange = () => { go(Number(control.value)); control.blur() }
}
menu(jump,programme.chapters)
menu(shot,programme.shots)
const eventMenu=find('#event')
eventMenu.add(new Option('選擇事件跳轉',''))
menu(eventMenu,programme.events.map(e => [e.start,e.title]))
eventMenu.onchange=()=>{
  if (eventMenu.value) go(Number(eventMenu.value))
  eventMenu.selectedIndex=0
}
const toggle=()=> video.paused ? video.play() : video.pause()
find('#play').onclick=video.onclick=toggle
find('#restart').onclick=()=>{go(0);video.play()}
find('#kahoot').onclick=()=>{video.pause();manager.suspend()}
find('#full').onclick=()=>document.fullscreenElement ? document.exitFullscreen() : find('main').requestFullscreen()
speed.onchange=()=>{updateRate(video.currentTime);speed.blur()}
let dragging=false
let continuePlayback=false
seek.onpointerdown=()=>{
  dragging=true
  continuePlayback=!video.paused
  video.pause()
}
function release(){
  if(!dragging)return
  dragging=false
  if(continuePlayback)video.play()
}
window.addEventListener('pointerup',release)
window.addEventListener('pointercancel',release)
seek.oninput=()=>go(Number(seek.value))
video.onseeking=()=>selectVote(-1)
document.addEventListener('keydown',event=>{
  if(event.ctrlKey||event.metaKey||event.altKey)return
  if(event.target!==seek && event.target.closest('select,input'))return
  if(event.code==='Space'){event.preventDefault();toggle()}
  if(event.key==='ArrowRight'||event.key==='ArrowLeft'){
    event.preventDefault()
    go(video.currentTime+(event.key==='ArrowRight'?1:-1)*(event.shiftKey?10:1))
  }
  if(!vote.hidden && /^[abcd]$/i.test(event.key)){
    const i='abcd'.indexOf(event.key.toLowerCase())
    if(i<2||vote.classList.contains('quiz'))selectVote(i)
  }
  if(event.key==='Escape'){showPanel(false);if(typeof showQr==='function')showQr(false)}
  if(/^q$/i.test(event.key)&&typeof showQr==='function')showQr(find('#qrBig').hidden)
})
function showPanel(open){
  find('#panel').hidden=!open
  find('#mix').setAttribute('aria-expanded',String(open))
}
find('#mix').onclick=()=>showPanel(find('#panel').hidden)
find('#close').onclick=()=>showPanel(false)
find('#studio').onchange=()=>find('#monitor').hidden=!find('#studio').checked
const resets=[]
const channels = programme.separateTracks
  ? [['music','背景音樂',find('#BGM')],['effects','音效',find('#SFX')],['voice','原有人聲',video]]
  : [['voice','影片聲音',video]]
for(const [id,name,track] of channels){
  const row=document.createElement('div')
  row.className='channel'
  row.innerHTML='<label><input type="checkbox" checked> '+name+'</label><input type="range" min="0" max="100" value="100"><output></output>'
  find('#channels').append(row)
  const [enabled,slider]=row.querySelectorAll('input')
  slider.id=id
  slider.setAttribute('aria-label',name+'音量')
  function apply(){
    track.muted=!enabled.checked
    // Separate tracks: reserve headroom for the dialogue and the two buses summed by the browser.
    track.volume=Number(slider.value)*(programme.separateTracks?.0075:.01)
    row.querySelector('output').value=slider.value+'%'
  }
  enabled.onchange=slider.oninput=apply
  resets.push(()=>{enabled.checked=true;slider.value='100';apply()})
}
find('#reset').onclick=()=>resets.forEach(reset=>reset())
find('#reset').click()
let lastActive
function monitor(t) {
  const active=programme.events.filter(e=>t>=e.start&&t<e.end)
  find('#position').textContent=stamp(t,true)+'　'+video.playbackRate+'×'+(video.paused?'　暫停':'')
  const key=active.map(e=>e.title+(t<e.start+(e.delay||0)?'待播':'')).join()
  if(key===lastActive)return
  lastActive=key
  const list=find('#active')
  list.textContent=active.length?'':'此段無配樂或音效'
  for(const e of active){
    const line=document.createElement('p')
    const name=document.createElement('b')
    const onset=e.start+(e.delay||0)
    name.textContent=e.id+'　'+e.title+(t<onset?'（待播）':'')
    line.append(name,document.createElement('br'),e.path.split('/').pop(),document.createElement('br'),
      stamp(onset,true)+' – '+stamp(e.end,true)+'　'+Number((100*e.volume).toFixed(1))+'%')
    list.append(line)
  }
}
function update(){
  // Chromium can seek a few microseconds before a decimal cue boundary.
  const t=Math.round(video.currentTime*1000)/1000
  if(!dragging)seek.value=t
  find('#elapsed').textContent=stamp(t)
  find('#play').textContent=video.paused?'播放':'暫停'
  if(document.activeElement!==jump)jump.selectedIndex=programme.chapters.findLastIndex(([time])=>time<=t)
  if(document.activeElement!==shot)shot.selectedIndex=programme.shots.findLastIndex(([time])=>time<=t)
  const active=windows.find(e=>t>=e.start&&t<e.end)
  if(active!==currentWindow){
    currentWindow=active
    vote.hidden=!active
    vote.classList.toggle('quiz',!!active && active.quiz)
    selectVote(-1)
  }
  updateRate(t)
  if(typeof liveVoteUpdate==='function')liveVoteUpdate(t,video.paused||video.seeking||dragging||video.readyState<3)
  if(!find('#panel').hidden&&find('#studio').checked)monitor(t)
  requestAnimationFrame(update)
}
video.addEventListener('timeupdate',()=>updateRate(Math.round(video.currentTime*1000)/1000))
update()
