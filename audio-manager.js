// The movie owns the clock. Both rendered buses share its zero point and sample rate.
class AudioManager {
  constructor(movie, tracks, fail) {
    this.movie = movie
    // Separate music/effects tracks, or none when the video already carries the full mix.
    this.tracks = tracks.filter(Boolean)
    this.running = false
    this.fail = fail
    for (const track of this.tracks) {
      track.addEventListener('error', () => fail('音軌載入失敗，請確認 ' + track.id + '.m4a 與播放器放在同一資料夾。'))
    }
    for (const event of ['pause','waiting','ended','seeking','emptied']) {
      movie.addEventListener(event, () => this.suspend())
    }
    movie.addEventListener('playing', () => this.resume())
    movie.addEventListener('seeked', () => {
      if (movie.paused) this.align()
      else if (movie.readyState >= 3) this.resume()
    })
    movie.addEventListener('ratechange', () => this.setRate())
    movie.addEventListener('timeupdate', () => this.sync())
  }
  align() {
    for (const track of this.tracks) {
      if (Math.abs(track.currentTime-this.movie.currentTime) > .012) track.currentTime = this.movie.currentTime
    }
  }
  setRate() {
    for (const track of this.tracks) track.playbackRate = this.movie.playbackRate
  }
  suspend() {
    this.running = false
    for (const track of this.tracks) track.pause()
  }
  resume() {
    if (this.movie.paused || this.movie.seeking || this.running) return
    this.running = true
    this.setRate()
    this.align()
    for (const track of this.tracks) {
      track.play().catch(error => {
        if (error.name !== 'AbortError') {
          this.movie.pause()
          this.fail('瀏覽器無法播放配樂，請再按播放。' + error.message)
        }
      })
    }
  }
  sync() {
    if (!this.running || this.movie.paused || this.movie.seeking) return
    const now = this.movie.currentTime
    const rate = this.movie.playbackRate
    for (const track of this.tracks) {
      if (track.seeking || track.readyState < 3 || track.ended) continue
      const error = now - track.currentTime
      if (Math.abs(error) > .085 * rate) {
        track.currentTime = now
      } else {
        const target = Math.abs(error) > .025 * rate ? rate + Math.sign(error)*rate*.025 : rate
        if (Math.abs(track.playbackRate-target) > .001) track.playbackRate = target
      }
    }
  }
}
