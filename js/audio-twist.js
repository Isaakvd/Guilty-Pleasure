/**
 * Web Audio & Dual-Deck Twist Playback Engine for Guilty Tracker.
 * Supports all 3 Audio Twist modes using browser-playable 30s audio previews:
 * 1) reverse: Fetches preview audio, decodes via Web Audio API, reverses PCM buffers, and plays backwards.
 * 2) warp:    Plays audio sped up (chipmunk ~1.8x) or slowed down (~0.58x) with preservesPitch=false,
 *             with optional smooth auto-normalization toward 1.0x or live manual speed control.
 * 3) double:  Plays two audio previews simultaneously with a live A/B balance crossfader.
 */

class AudioTwistEngine {
  constructor() {
    this.ctx = null;
    this.mode = null; // "reverse" | "warp" | "double" | "normal"
    this.isPlaying = false;
    this.isLoading = false;
    this.error = "";

    // Reverse mode Web Audio nodes
    this.reversedBuffer = null;
    this.normalBuffer = null;
    this.bufferSource = null;
    this.bufferGain = null;
    this.bufferStartedAt = 0;
    this.bufferOffset = 0;
    this.bufferDuration = 0;

    // HTMLAudio elements for warp / double / normal fallback
    this.audioA = null;
    this.audioB = null;
    this.warpRate = 1.0;
    this.warpStartRate = 1.8;
    this.warpDirection = "fast"; // "fast" | "slow"
    this.warpAutoNormalize = true;
    this.warpTimer = null;
    this.doubleBalance = 0.5; // 0 = all A, 0.5 = 50/50, 1 = all B
    this.progressTimer = null;
    this.onUpdate = null;

    // Cache decoded AudioBuffers by URL so replaying is instant
    this.bufferCache = new Map();
    this.loadNonce = 0;
  }

  _ensureCtx() {
    if (!this.ctx) {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) throw new Error("Web Audio API is not supported in this browser.");
      this.ctx = new Ctx();
    }
    if (this.ctx.state === "suspended") {
      this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  _emit() {
    if (typeof this.onUpdate === "function") {
      this.onUpdate(this.getStatus());
    }
  }

  getStatus() {
    let progress = 0;
    let currentTime = 0;
    let duration = 0;

    if (this.mode === "reverse" && this.bufferDuration > 0) {
      duration = this.bufferDuration;
      if (this.isPlaying && this.ctx) {
        currentTime = Math.min(duration, this.bufferOffset + (this.ctx.currentTime - this.bufferStartedAt));
      } else {
        currentTime = this.bufferOffset;
      }
      progress = duration > 0 ? Math.max(0, Math.min(1, currentTime / duration)) : 0;
    } else if (this.audioA) {
      duration = Number.isFinite(this.audioA.duration) ? this.audioA.duration : 30;
      currentTime = this.audioA.currentTime || 0;
      progress = duration > 0 ? Math.max(0, Math.min(1, currentTime / duration)) : 0;
    }

    return {
      mode: this.mode,
      isPlaying: this.isPlaying,
      isLoading: this.isLoading,
      error: this.error,
      progress,
      currentTime,
      duration,
      warpRate: this.warpRate,
      warpDirection: this.warpDirection,
      warpAutoNormalize: this.warpAutoNormalize,
      doubleBalance: this.doubleBalance,
    };
  }

  stop() {
    this.loadNonce += 1;
    this._clearTimers();

    if (this.bufferSource) {
      try {
        this.bufferSource.onended = null;
        this.bufferSource.stop();
        this.bufferSource.disconnect();
      } catch {
        // Ignore already stopped
      }
      this.bufferSource = null;
    }

    if (this.audioA) {
      try {
        this.audioA.pause();
        this.audioA.src = "";
      } catch {
        // Ignore
      }
      this.audioA = null;
    }

    if (this.audioB) {
      try {
        this.audioB.pause();
        this.audioB.src = "";
      } catch {
        // Ignore
      }
      this.audioB = null;
    }

    this.isPlaying = false;
    this.isLoading = false;
    this.error = "";
    this.bufferOffset = 0;
    this._emit();
  }

  _clearTimers() {
    if (this.warpTimer) {
      window.clearInterval(this.warpTimer);
      this.warpTimer = null;
    }
    if (this.progressTimer) {
      window.clearInterval(this.progressTimer);
      this.progressTimer = null;
    }
  }

  _startProgressTicker() {
    if (this.progressTimer) window.clearInterval(this.progressTimer);
    this.progressTimer = window.setInterval(() => {
      if (this.isPlaying) this._emit();
    }, 180);
  }

  async _fetchAudioArrayBuffer(url) {
    const cleanUrl = String(url || "").trim();
    if (!cleanUrl) throw new Error("No preview audio URL available for this track.");

    // 1) Try direct fetch first (works on GitHub Pages / Vercel if CORS headers allow)
    try {
      const resp = await fetch(cleanUrl, { mode: "cors" });
      if (resp.ok) {
        return await resp.arrayBuffer();
      }
    } catch {
      // Fall through to local server proxy
    }

    // 2) Fallback to local server.py CORS-safe audio proxy
    const proxyResp = await fetch(`./api/audio-proxy?url=${encodeURIComponent(cleanUrl)}`);
    if (!proxyResp.ok) {
      throw new Error("Could not load preview audio for reversing. Run via server.py or try another track.");
    }
    return await proxyResp.arrayBuffer();
  }

  async _getReversedAndNormalBuffers(url) {
    if (this.bufferCache.has(url)) {
      return this.bufferCache.get(url);
    }
    const ctx = this._ensureCtx();
    const arrayBuf = await this._fetchAudioArrayBuffer(url);
    const decoded = await ctx.decodeAudioData(arrayBuf.slice(0));

    // Create a reversed clone of every channel
    const rev = ctx.createBuffer(decoded.numberOfChannels, decoded.length, decoded.sampleRate);
    for (let ch = 0; ch < decoded.numberOfChannels; ch++) {
      const src = decoded.getChannelData(ch);
      const dst = rev.getChannelData(ch);
      const len = src.length;
      for (let i = 0; i < len; i++) {
        dst[i] = src[len - 1 - i];
      }
    }

    const entry = { normal: decoded, reversed: rev };
    if (this.bufferCache.size > 20) {
      const oldestKey = this.bufferCache.keys().next().value;
      this.bufferCache.delete(oldestKey);
    }
    this.bufferCache.set(url, entry);
    return entry;
  }

  async playReverse(previewUrl) {
    this.stop();
    const nonce = this.loadNonce;
    this.mode = "reverse";
    this.isLoading = true;
    this.error = "";
    this._emit();

    try {
      const { reversed, normal } = await this._getReversedAndNormalBuffers(previewUrl);
      if (nonce !== this.loadNonce) return;
      this.reversedBuffer = reversed;
      this.normalBuffer = normal;
      this.bufferDuration = reversed.duration;
      this.bufferOffset = 0;
      this.isLoading = false;
      this._startBufferPlayback(reversed, 0);
    } catch (err) {
      if (nonce !== this.loadNonce) return;
      this.isLoading = false;
      this.error = err?.message || "Could not reverse this preview track.";
      this._emit();
    }
  }

  _startBufferPlayback(buffer, offset = 0) {
    const ctx = this._ensureCtx();
    if (this.bufferSource) {
      try {
        this.bufferSource.onended = null;
        this.bufferSource.stop();
        this.bufferSource.disconnect();
      } catch {
        // Ignore
      }
    }
    const src = ctx.createBufferSource();
    src.buffer = buffer;
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.95, ctx.currentTime);
    src.connect(gain).connect(ctx.destination);

    const safeOffset = Math.max(0, Math.min(buffer.duration - 0.05, offset));
    this.bufferSource = src;
    this.bufferGain = gain;
    this.bufferOffset = safeOffset;
    this.bufferStartedAt = ctx.currentTime;
    this.bufferDuration = buffer.duration;
    this.isPlaying = true;

    src.onended = () => {
      if (this.bufferSource === src) {
        this.isPlaying = false;
        this.bufferOffset = 0;
        this._clearTimers();
        this._emit();
      }
    };

    src.start(0, safeOffset);
    this._startProgressTicker();
    this._emit();
  }

  async playWarp(previewUrl, { direction = "fast", autoNormalize = true } = {}) {
    this.stop();
    const nonce = this.loadNonce;
    this.mode = "warp";
    this.warpDirection = direction === "slow" ? "slow" : "fast";
    this.warpStartRate = this.warpDirection === "slow" ? 0.56 : 1.85;
    this.warpRate = this.warpStartRate;
    this.warpAutoNormalize = Boolean(autoNormalize);
    this.isLoading = true;
    this.error = "";
    this._emit();

    try {
      const audio = new Audio(previewUrl);
      audio.loop = true;
      this._applyPlaybackRate(audio, this.warpRate);

      this.audioA = audio;
      audio.addEventListener("ended", () => {
        if (this.audioA === audio && !audio.loop) {
          this.isPlaying = false;
          this._clearTimers();
          this._emit();
        }
      });

      await audio.play();
      if (nonce !== this.loadNonce) {
        audio.pause();
        return;
      }

      this.isLoading = false;
      this.isPlaying = true;
      this._startProgressTicker();

      if (this.warpAutoNormalize) {
        const rampDurationMs = 22000;
        const startedAt = Date.now();
        const startRate = this.warpStartRate;
        this.warpTimer = window.setInterval(() => {
          if (!this.audioA || !this.isPlaying || !this.warpAutoNormalize) return;
          const t = Math.min(1, (Date.now() - startedAt) / rampDurationMs);
          // Ease slowly at first so the warped opening lasts, then converge smoothly to 1.0x
          const eased = t * t * (3 - 2 * t);
          const nextRate = startRate + (1.0 - startRate) * eased;
          this.warpRate = Math.round(nextRate * 100) / 100;
          this._applyPlaybackRate(this.audioA, this.warpRate);
          this._emit();
          if (t >= 1 && this.warpTimer) {
            window.clearInterval(this.warpTimer);
            this.warpTimer = null;
          }
        }, 250);
      }

      this._emit();
    } catch (err) {
      if (nonce !== this.loadNonce) return;
      this.isLoading = false;
      this.error = err?.message || "Tap Play to start warped audio.";
      this._emit();
    }
  }

  _applyPlaybackRate(audio, rate) {
    if (!audio) return;
    const clamped = Math.max(0.5, Math.min(2.2, Number(rate) || 1.0));
    audio.playbackRate = clamped;
    if ("preservesPitch" in audio) audio.preservesPitch = false;
    if ("mozPreservesPitch" in audio) audio.mozPreservesPitch = false;
    if ("webkitPreservesPitch" in audio) audio.webkitPreservesPitch = false;
  }

  setWarpRate(rate, { disableAuto = true } = {}) {
    const clamped = Math.max(0.5, Math.min(2.2, Number(rate) || 1.0));
    this.warpRate = Math.round(clamped * 100) / 100;
    if (disableAuto) {
      this.warpAutoNormalize = false;
      if (this.warpTimer) {
        window.clearInterval(this.warpTimer);
        this.warpTimer = null;
      }
    }
    if (this.audioA) {
      this._applyPlaybackRate(this.audioA, this.warpRate);
    }
    this._emit();
  }

  nudgeWarpCloserToNormal() {
    const diff = 1.0 - this.warpRate;
    if (Math.abs(diff) <= 0.08) {
      this.setWarpRate(1.0);
    } else {
      this.setWarpRate(this.warpRate + diff * 0.42);
    }
  }

  async playDouble(previewUrlA, previewUrlB, { balance = 0.5 } = {}) {
    this.stop();
    const nonce = this.loadNonce;
    this.mode = "double";
    this.doubleBalance = Math.max(0, Math.min(1, Number(balance)));
    this.isLoading = true;
    this.error = "";
    this._emit();

    try {
      const audioA = new Audio(previewUrlA);
      const audioB = new Audio(previewUrlB);
      audioA.loop = true;
      audioB.loop = true;
      this.audioA = audioA;
      this.audioB = audioB;
      this._applyDoubleBalance();

      await Promise.all([audioA.play(), audioB.play()]);
      if (nonce !== this.loadNonce) {
        audioA.pause();
        audioB.pause();
        return;
      }

      this.isLoading = false;
      this.isPlaying = true;
      this._startProgressTicker();
      this._emit();
    } catch (err) {
      if (nonce !== this.loadNonce) return;
      this.isLoading = false;
      this.error = err?.message || "Tap Play to launch both tracks together.";
      this._emit();
    }
  }

  _applyDoubleBalance() {
    if (!this.audioA || !this.audioB) return;
    // Equal-power-ish blend so 0.5 plays both clearly at ~0.85
    const b = this.doubleBalance;
    this.audioA.volume = Math.max(0, Math.min(1, b <= 0.5 ? 0.9 : (1 - b) * 1.8));
    this.audioB.volume = Math.max(0, Math.min(1, b >= 0.5 ? 0.9 : b * 1.8));
  }

  setDoubleBalance(balance) {
    this.doubleBalance = Math.max(0, Math.min(1, Number(balance)));
    this._applyDoubleBalance();
    this._emit();
  }

  async playNormal(previewUrl) {
    this.stop();
    const nonce = this.loadNonce;
    this.mode = "normal";
    this.isLoading = true;
    this.error = "";
    this._emit();

    try {
      const audio = new Audio(previewUrl);
      this.audioA = audio;
      audio.addEventListener("ended", () => {
        if (this.audioA === audio) {
          this.isPlaying = false;
          this._clearTimers();
          this._emit();
        }
      });
      await audio.play();
      if (nonce !== this.loadNonce) {
        audio.pause();
        return;
      }
      this.isLoading = false;
      this.isPlaying = true;
      this._startProgressTicker();
      this._emit();
    } catch (err) {
      if (nonce !== this.loadNonce) return;
      this.isLoading = false;
      this.error = err?.message || "Could not play audio preview.";
      this._emit();
    }
  }

  togglePause() {
    if (this.mode === "reverse") {
      if (!this.reversedBuffer) return;
      if (this.isPlaying && this.ctx) {
        this.bufferOffset = Math.min(
          this.bufferDuration,
          this.bufferOffset + (this.ctx.currentTime - this.bufferStartedAt)
        );
        if (this.bufferSource) {
          try {
            this.bufferSource.onended = null;
            this.bufferSource.stop();
          } catch {}
          this.bufferSource = null;
        }
        this.isPlaying = false;
        this._clearTimers();
        this._emit();
      } else {
        this._startBufferPlayback(this.reversedBuffer, this.bufferOffset >= this.bufferDuration - 0.1 ? 0 : this.bufferOffset);
      }
      return;
    }

    if (this.audioA) {
      if (this.isPlaying) {
        this.audioA.pause();
        if (this.audioB) this.audioB.pause();
        this.isPlaying = false;
        this._emit();
      } else {
        this.audioA.play().catch(() => {});
        if (this.audioB) this.audioB.play().catch(() => {});
        this.isPlaying = true;
        this._startProgressTicker();
        this._emit();
      }
    }
  }
}

export const twistEngine = new AudioTwistEngine();
