// Send 20 ms frames at the same 16 kHz rate used by the dictation endpoint.
const RATE = 16000
const FRAME = RATE / 50

class VoiceCapture extends AudioWorkletProcessor {
  phase = 0
  sum = 0
  count = 0
  offset = 0
  squares = 0
  frame = new Float32Array(FRAME)

  process(inputs) {
    const channel = inputs[0]?.[0]
    if (!channel) return true
    for (const value of channel) {
      this.phase += RATE
      this.sum += value
      this.count++
      if (this.phase < sampleRate) continue
      this.phase -= sampleRate
      const sample = this.sum / this.count
      this.sum = 0
      this.count = 0
      this.frame[this.offset++] = sample
      this.squares += sample * sample
      if (this.offset < FRAME) continue
      this.port.postMessage({ samples: this.frame, rms: Math.sqrt(this.squares / FRAME) }, [this.frame.buffer])
      this.frame = new Float32Array(FRAME)
      this.offset = 0
      this.squares = 0
    }
    return true
  }
}

registerProcessor('cica-voice-capture', VoiceCapture)
