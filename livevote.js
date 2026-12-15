// Phone play for the video player.
// The video's currentTime is the only clock: every frame the player works out which question
// window it is in and tells the vote server to open, hold, close (and reveal) that question.
// The server is the cloud copy by default, so students use their own network; the video itself
// never leaves this computer. Without a reachable server only the on-screen buttons work, as a
// local vote, and no phone numbers are ever shown.
const DEFAULT_SERVER = 'https://tense-vote.onrender.com/'
const live = {
  online: false, base: '', joinUrl: '', key: '', questions: [], needsKey: false, viewer: false,
  sent: { round: '', phase: 'idle' }, sentAt: 0, sentRemaining: 0,
  counts: {}, total: 0, phones: 0, players: 0, serverRound: '', error: '',
  board: false, leaderboard: [], boardSent: null,
  queue: Promise.resolve(), lastPoll: 0, polling: false, connecting: false
}
// Teacher password: only needed when the server has one (TEACHER_KEY). Typed once, remembered in this browser.
// Without it the page is "watch only": the video plays, but it does not drive the class's phones.
try {
  const fromUrl = new URLSearchParams(location.search).get('key')
  if (fromUrl) localStorage.setItem('teacherKey', fromUrl)
  live.key = fromUrl || localStorage.getItem('teacherKey') || ''
} catch {}

const liveBox = find('#live')
const liveQrBig = find('#qrBig')
const boardBig = find('#boardBig')
// The champion screen appears on its own when the video finishes (and stays until it is closed or the video moves back).
const BOARD_AT = programme.boardAt ?? programme.duration - 0.2

function api(path) { return new URL('api/' + path, live.base).href }
function hostHeaders() {
  const headers = { 'Content-Type': 'application/json' }
  if (live.key) headers['X-Host-Key'] = live.key
  return headers
}

function liveRound(q) {
  // Phones get the same wording the video shows: Chinese prompt for the debate, gap sentence for the quiz.
  return {
    round: 'q' + q.number,
    question: '第 ' + q.number + ' 題｜' + q.titleZh,
    prompt: q.type === 'quiz' ? q.gapSentence : q.promptZh,
    options: q.options
  }
}
function prepareQuestions(data) {
  const list = data.questions
  live.questions = list.map((q, i) => {
    const next = list[i + 1] ? list[i + 1].chapterStart : data.recap
    // Keep the class result on screen through the judge's explanation, but not into the next question.
    return { ...q, round: 'q' + q.number, resultEnd: Math.min(next, q.revealAt + 17) }
  })
}

function liveState(t, holding) {
  for (const q of live.questions) {
    if (t >= q.voteStart && t < q.revealAt) return { q, phase: holding ? 'held' : 'open', remaining: q.revealAt - t }
    if (t >= q.revealAt && t < q.resultEnd) return { q, phase: 'closed', remaining: 0 }
  }
  return { q: null, phase: 'idle', remaining: 0 }
}

function post(path, body) {
  // Serialize so a fast seek or pause never reaches the server out of order.
  live.queue = live.queue.then(() => fetch(api(path), { method: 'POST', headers: hostHeaders(), body: JSON.stringify(body) })
    .then(async r => {
      const data = await r.json()
      if (r.status === 403) { live.viewer = true; throw new Error('老師密碼不對，現在只能觀看') }
      if (!r.ok) throw new Error(data.error)
      live.error = ''
      readServer(data)
    })
    .catch(e => { live.error = e.message || '無法連線'; drawLiveStatus() }))
}
function readServer(data) {
  live.serverRound = data.round
  live.counts = data.counts || {}
  live.total = data.total || 0
  if (typeof data.phones === 'number') live.phones = data.phones
  if (typeof data.players === 'number') live.players = data.players
  live.board = !!data.board
  live.leaderboard = data.leaderboard || []
  drawLive()
  drawBoard()
}
function pollServer() {
  if (live.polling) return
  live.polling = true
  live.lastPoll = performance.now()
  fetch(api('state?view=host'), { cache: 'no-store' }).then(r => r.json()).then(readServer)
    .catch(() => {}).finally(() => { live.polling = false })
}

// Called from the player's animation loop.
function liveVoteUpdate(t, holding) {
  if (!live.online || live.viewer) return
  const now = performance.now()
  if (find('#liveSync').checked) {
    const s = liveState(t, holding)
    const round = s.q ? s.q.round : live.sent.round
    const prev = live.sent
    let body = null
    if (s.q && s.q.round !== prev.round) {
      // A different question: rebuild it from the current time with an empty ballot box.
      body = { action: s.phase, reset: true, remaining: s.remaining, ...liveRound(s.q) }
    } else if (s.phase === 'idle' && prev.round && live.questions.some(q => q.round === prev.round && t < q.voteStart)) {
      // Rewound to before the last question (seek back or replay): its ballot box empties.
      body = { action: 'idle', reset: true, remaining: 0 }
    } else if (s.phase !== prev.phase) {
      const fresh = (s.phase === 'open' || s.phase === 'held') && !(prev.phase === 'open' || prev.phase === 'held')
      body = { action: s.phase, reset: fresh, remaining: s.remaining }
    } else if (s.phase === 'open' || s.phase === 'held') {
      // Re-sync the server's countdown after a stall or a one-second step inside the window.
      const expected = s.phase === 'open' ? live.sentRemaining - (now - live.sentAt) / 1000 : live.sentRemaining
      if (Math.abs(expected - s.remaining) > 0.35) body = { action: s.phase, remaining: s.remaining }
    }
    // The video reveals the answer at revealAt; the phones reveal it (and score it) at the same moment.
    if (body && body.action === 'closed' && s.q) body.reveal = { answer: s.q.answer, feedback: s.q.feedbackEn || '' }
    if (body) {
      post('control', body)
      live.sent = { round: body.action === 'idle' && body.reset ? '' : round, phase: s.phase }
      live.sentAt = now
      live.sentRemaining = s.remaining
      if (body.reset) { live.counts = {}; live.total = 0 }
      drawLive()
    }
    drawLiveClock(s)
    // Leaderboard at the closing shot; seeking back before it puts it away again.
    const wantBoard = t >= BOARD_AT || video.ended
    if (wantBoard !== live.boardSent) { live.boardSent = wantBoard; post('board', { show: wantBoard }) }
  }
  if (now - live.lastPoll > (live.sent.phase === 'idle' && !live.board ? 2000 : 600)) pollServer()
}

let lastLiveKey = ''
function drawLive() {
  if (!live.online) return
  const s = live.sent
  const q = live.questions.find(x => x.round === s.round)
  const showCorner = find('#liveSync').checked && find('#liveCorner').checked && q && s.phase !== 'idle' && !live.board
  liveBox.hidden = !showCorner
  drawLiveStatus()
  if (!showCorner) { lastLiveKey = ''; return }
  const key = [s.round, s.phase, live.total, JSON.stringify(live.counts), live.joinUrl, live.serverRound].join('|')
  if (key === lastLiveKey) return
  lastLiveKey = key
  // The quiz screens (questions 9-12) carry text right up to the corners: use a slim strip there, no QR.
  liveBox.className = (s.phase === 'closed' ? 'tally' : 'ballot') + (q.type === 'quiz' && s.phase !== 'closed' ? ' compact' : '')
  liveBox.replaceChildren()
  if (s.phase === 'closed') {
    const counts = live.serverRound === s.round ? live.counts : {}
    const total = Object.values(counts).reduce((a, b) => a + b, 0)
    const head = document.createElement('p')
    head.className = 'liveHead'
    head.textContent = total ? '全班投票 Class vote · ' + total + ' 人' : '這題沒有收到手機作答 No phone answers'
    liveBox.append(head)
    for (const k of Object.keys(q.options)) {
      const n = counts[k] || 0, pct = total ? Math.round(n / total * 100) : 0
      const row = document.createElement('div')
      row.className = 'liveRow' + (k === q.answer ? ' correct' : '')
      row.innerHTML = '<b></b><span class="liveBar"><i></i></span><strong></strong>'
      row.querySelector('b').textContent = k
      row.querySelector('i').style.width = pct + '%'
      row.querySelector('strong').textContent = n + '（' + pct + '%）'
      liveBox.append(row)
    }
  } else {
    const qr = document.createElement('div')
    qr.className = 'liveQr'
    qr.innerHTML = qrSvg(live.joinUrl, 3)
    const text = document.createElement('div')
    text.className = 'liveText'
    text.innerHTML = '<b>手機作答</b><small>Scan to play</small><span class="liveClock"></span><span class="liveCount"></span>'
    text.querySelector('.liveCount').textContent = '已作答 ' + live.total + ' 人' + (s.phase === 'held' ? ' · 暫停' : '')
    if (q.type === 'quiz') liveBox.append(text)
    else liveBox.append(qr, text)
  }
}
function drawLiveClock(s) {
  const clock = liveBox.querySelector('.liveClock')
  if (clock) clock.textContent = s.phase === 'open' || s.phase === 'held' ? Math.ceil(s.remaining) + ' 秒' : ''
}

let boardKey = ''
function drawBoard() {
  const show = live.online && live.board
  boardBig.hidden = !show
  find('#boardBtn').setAttribute('aria-pressed', String(!!show))
  if (!show) { boardKey = ''; return }
  const list = live.leaderboard
  const key = JSON.stringify(list)
  if (key === boardKey) return
  const first = !boardKey
  boardKey = key
  const top = list.filter(r => r.rank === 1)
  const champ = find('#bChamp')
  champ.replaceChildren()
  if (!list.length) champ.textContent = '還沒有人輸入暱稱'
  else if (top[0].score === 0) champ.textContent = '還沒有人得分'
  else {
    const label = document.createElement('small')
    label.textContent = top.length > 1 ? '並列冠軍 CHAMPIONS' : '冠軍 CHAMPION'
    champ.append(label, top.map(r => r.name).join('、') + '（' + top[0].score + ' 分）')
  }
  champ.classList.toggle('reveal', first)
  if (first && list.length && top[0].score > 0) confetti()
  find('#bList').replaceChildren(...list.slice(0, 10).map(r => {
    const li = document.createElement('li')
    if (r.rank === 1 && r.score > 0) li.className = 'top'
    const b = document.createElement('b')
    b.textContent = r.rank === 1 && r.score > 0 ? '🥇' : r.rank === 2 ? '🥈' : r.rank === 3 ? '🥉' : r.rank
    const n = document.createElement('span'); n.textContent = r.name
    const s = document.createElement('strong'); s.textContent = r.score + ' 分'
    li.append(b, n, s)
    return li
  }))
}

// A short burst of paper confetti over the video when the champion is revealed.
function confetti() {
  const canvas = find('#confetti')
  const ctx = canvas.getContext('2d')
  const w = canvas.width = canvas.clientWidth * devicePixelRatio
  const h = canvas.height = canvas.clientHeight * devicePixelRatio
  const colors = ['#e4ce9f', '#d6b25e', '#fbf6ec', '#2f6f6a', '#8a4f3d', '#b8913f']
  const bits = Array.from({ length: 160 }, () => ({
    x: Math.random() * w, y: -Math.random() * h * 0.5, s: (4 + Math.random() * 6) * devicePixelRatio,
    vx: (Math.random() - 0.5) * 2 * devicePixelRatio, vy: (2 + Math.random() * 3) * devicePixelRatio,
    r: Math.random() * Math.PI, vr: (Math.random() - 0.5) * 0.2, c: colors[Math.floor(Math.random() * colors.length)]
  }))
  const start = performance.now()
  canvas.hidden = false
  ;(function frame(now) {
    ctx.clearRect(0, 0, w, h)
    for (const b of bits) {
      b.x += b.vx; b.y += b.vy; b.r += b.vr
      ctx.save(); ctx.translate(b.x, b.y); ctx.rotate(b.r); ctx.fillStyle = b.c
      ctx.fillRect(-b.s / 2, -b.s / 4, b.s, b.s / 2); ctx.restore()
    }
    if (now - start < 5000 && !boardBig.hidden) requestAnimationFrame(frame)
    else { ctx.clearRect(0, 0, w, h); canvas.hidden = true }
  })(start)
}

function drawLiveStatus() {
  const state = find('#liveState')
  if (live.connecting) state.textContent = '連線到 ' + live.base + ' …（免費雲端休眠時要等約 1 分鐘）'
  else if (!live.online) state.textContent = '連不到投票伺服器：只有畫面上的本機投票。網路恢復後會自動重試。'
  else if (live.viewer) state.textContent = '觀看模式：請在下方輸入老師密碼，才會帶全班的手機作答。'
  else if (live.error) state.textContent = '投票伺服器錯誤：' + live.error
  else state.textContent = '已連線 ' + live.base + ' · ' + live.phones + ' 支手機在線 · ' + live.players + ' 人已輸入暱稱'
  find('#qrPhones').textContent = live.online ? live.phones + ' 支手機已連上 phones connected' : ''
  find('#qrPlayers').textContent = live.online ? live.players + ' 人已輸入暱稱' : ''
}

function qrSvg(url, cell) {
  try { const q = qrcode(0, 'M'); q.addData(url); q.make(); return q.createSvgTag({ cellSize: cell, margin: 2, scalable: true }) } catch { return '' }
}
function showQr(open) {
  if (open && !live.online) return
  liveQrBig.hidden = !open
  find('#qrBtn').setAttribute('aria-pressed', String(open))
}

find('#qrBtn').onclick = () => showQr(liveQrBig.hidden)
liveQrBig.onclick = () => showQr(false)
find('#boardBtn').onclick = () => { live.boardSent = !live.board; post('board', { show: !live.board }) }
document.addEventListener('keydown', e => {
  if (e.ctrlKey || e.metaKey || e.altKey || e.target.closest('select,input')) return
  if (/^l$/i.test(e.key) && live.online) find('#boardBtn').click()
})
find('#liveCorner').onchange = () => { lastLiveKey = ''; drawLive() }
const liveSync = find('#liveSync')
try { const v = localStorage.getItem('liveSync2'); if (v) liveSync.checked = v === '1' } catch {}
liveSync.onchange = () => {
  try { localStorage.setItem('liveSync2', liveSync.checked ? '1' : '0') } catch {}
  // Hand the phones back cleanly: forget what was sent so the next frame rebuilds from the current time.
  live.sent = { round: '', phase: 'idle' }
  live.boardSent = null
  lastLiveKey = ''
  drawLive()
}
// Two presses within 4 seconds clear every score (nicknames stay), for a new class.
let clearArmed = 0
find('#clearScores').onclick = () => {
  const btn = find('#clearScores')
  if (Date.now() - clearArmed < 4000) { clearArmed = 0; btn.textContent = '清空分數（新的一場）'; post('board', { resetScores: true }); return }
  clearArmed = Date.now(); btn.textContent = '再按一次確認清空'
  setTimeout(() => { if (clearArmed && Date.now() - clearArmed >= 4000) { clearArmed = 0; btn.textContent = '清空分數（新的一場）' } }, 4100)
}
// Where the corner card sits, so it never covers the score or the question in the video. Remembered per browser.
const liveSpot = find('#liveSpot')
try { liveSpot.value = localStorage.getItem('liveSpot') || 'tr' } catch {}
liveBox.dataset.spot = liveSpot.value
liveSpot.onchange = () => { liveBox.dataset.spot = liveSpot.value; try { localStorage.setItem('liveSpot', liveSpot.value) } catch {} }

// Which server: the one typed in the panel (or ?server=), else this page's own server when it has one,
// else the cloud default.
async function chooseServer() {
  let manual = ''
  try { manual = new URLSearchParams(location.search).get('server') || localStorage.getItem('voteServer') || '' } catch {}
  find('#voteServer').value = manual
  if (manual) return manual.endsWith('/') ? manual : manual + '/'
  if (location.protocol.startsWith('http')) {
    try {
      const r = await fetch(new URL('api/health', location.href), { cache: 'no-store' })
      if (r.ok && (await r.json()).ok) return new URL('./', location.href).href
    } catch {}
  }
  return DEFAULT_SERVER
}
async function connect() {
  live.base = await chooseServer()
  live.connecting = true
  drawLiveStatus()
  try {
    const r = await fetch(api('health'), { cache: 'no-store' })
    const info = await r.json()
    if (!info.ok) throw 0
    live.joinUrl = info.publicUrl || new URL('vote/', live.base).href
    // A local server lists LAN addresses; phones need one of those, not 127.0.0.1.
    if (/^(127\.|localhost|\[::1\])/.test(new URL(live.base).host) && info.lanUrls && info.lanUrls[0]) live.joinUrl = info.lanUrls[0]
    live.needsKey = !!info.needsKey
    live.viewer = false
    if (live.needsKey) {
      const check = await fetch(api('check'), { method: 'POST', headers: hostHeaders(), body: '{}' })
      live.viewer = !check.ok
    }
    find('#keyRow').hidden = !live.needsKey
    live.online = true
    live.connecting = false
    find('#qrBtn').hidden = false
    find('#boardBtn').hidden = false
    find('#qrCode').innerHTML = qrSvg(live.joinUrl, 8)
    find('#qrUrl').textContent = live.joinUrl
    lastLiveKey = ''
    drawLiveStatus()
    pollServer()
  } catch {
    live.connecting = false
    drawLiveStatus()
    setTimeout(connect, 8000) // a sleeping free server or a dropped network: keep trying
  }
}
find('#teacherKey').onchange = () => {
  live.key = find('#teacherKey').value.trim()
  try { localStorage.setItem('teacherKey', live.key) } catch {}
  live.online = false
  live.sent = { round: '', phase: 'idle' }
  live.boardSent = null
  connect()
}
find('#teacherKey').value = live.key
find('#voteServer').onchange = () => {
  try { localStorage.setItem('voteServer', find('#voteServer').value.trim()) } catch {}
  live.online = false
  live.sent = { round: '', phase: 'idle' }
  live.boardSent = null
  connect()
}

prepareQuestions(quizData)
drawLiveStatus()
connect()
