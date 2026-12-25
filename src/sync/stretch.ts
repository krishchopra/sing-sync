/** Slows audio without changing its pitch (WSOLA). Output is exactly `length` samples per channel. */
export function stretch(channels: Float32Array[], ratio: number, length: number): Float32Array<ArrayBuffer>[] {
  const frame = 2048
  const hop = frame / 2
  const reach = 512
  const inputLength = channels[0].length
  const mono = new Float32Array(inputLength)
  for (const c of channels) for (let i = 0; i < inputLength; i++) mono[i] += c[i]
  const out = channels.map(() => new Float32Array(length + frame))
  let previous = 0

  for (let n = 0; n * hop < length; n++) {
    let start = 0
    if (n > 0) {
      const ideal = Math.round((n * hop) / ratio)
      const natural = previous + hop
      let best = -Infinity
      start = ideal
      for (let d = -reach; d <= reach; d += 4) {
        const at = ideal + d
        if (at < 0) continue
        let dot = 0
        let energy = 1e-9
        for (let i = 0; i < hop; i += 4) {
          const v = mono[at + i] ?? 0
          dot += v * (mono[natural + i] ?? 0)
          energy += v * v
        }
        const score = dot / Math.sqrt(energy)
        if (score > best) {
          best = score
          start = at
        }
      }
    }
    channels.forEach((c, ch) => {
      for (let i = 0; i < frame; i++) {
        const fadeIn = n === 0 && i < hop ? 1 : 0.5 - 0.5 * Math.cos((Math.PI * i) / hop)
        const at = n * hop + i
        if (at < out[ch].length) out[ch][at] += (c[start + i] ?? 0) * fadeIn
      }
    })
    previous = start
  }
  return out.map((c) => c.slice(0, length))
}
