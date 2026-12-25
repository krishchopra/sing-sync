/** Finds one sound inside another. This is how a device knows exactly which moment of the track it is hearing. */

function fft(re: Float64Array, im: Float64Array, inverse = false): void {
  const n = re.length
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1
    for (; j & bit; bit >>= 1) j ^= bit
    j ^= bit
    if (i < j) {
      ;[re[i], re[j]] = [re[j], re[i]]
      ;[im[i], im[j]] = [im[j], im[i]]
    }
  }
  for (let size = 2; size <= n; size <<= 1) {
    const half = size >> 1
    const step = ((inverse ? 2 : -2) * Math.PI) / size
    const cos = new Float64Array(half)
    const sin = new Float64Array(half)
    for (let k = 0; k < half; k++) {
      cos[k] = Math.cos(step * k)
      sin[k] = Math.sin(step * k)
    }
    for (let i = 0; i < n; i += size) {
      for (let k = 0; k < half; k++) {
        const a = i + k
        const b = a + half
        const x = re[b] * cos[k] - im[b] * sin[k]
        const y = re[b] * sin[k] + im[b] * cos[k]
        re[b] = re[a] - x
        im[b] = im[a] - y
        re[a] += x
        im[a] += y
      }
    }
  }
}

/** Unrelated sounds score 4 to 9, and the right spot in a call's mix usually scores over 20. */
export const CONFIDENT = 10

export interface Match {
  /** Index in `haystack` where `needle` begins, to a fraction of a sample. */
  position: number
  /** Peak height over the typical correlation. See CONFIDENT. */
  confidence: number
}

/**
 * Whitened cross-correlation: a singer holding the same note as the track would otherwise pull the
 * peak off by a few pitch periods. `expected` breaks ties between repeats of a loop.
 */
export function findSound(needle: Float32Array, haystack: Float32Array, expected?: number): Match | null {
  const lags = haystack.length - needle.length + 1
  if (lags < 3) return null
  let energy = 0
  for (const v of needle) energy += v * v
  if (energy / needle.length < 1e-8) return null

  let n = 1
  while (n < haystack.length + needle.length) n <<= 1
  // Both signals are real, so they share one transform.
  const re = new Float64Array(n)
  const im = new Float64Array(n)
  re.set(haystack)
  im.set(needle)
  fft(re, im)
  const cr = new Float64Array(n)
  const ci = new Float64Array(n)
  let mean = 0
  for (let i = 0; i < n; i++) {
    const j = (n - i) & (n - 1)
    const hr = (re[i] + re[j]) / 2
    const hi = (im[i] - im[j]) / 2
    const xr = (im[i] + im[j]) / 2
    const xi = (re[j] - re[i]) / 2
    cr[i] = hr * xr + hi * xi
    ci[i] = hi * xr - hr * xi
    mean += Math.hypot(cr[i], ci[i]) / n
  }
  if (mean === 0) return null
  for (let i = 0; i < n; i++) {
    const w = 1 / (Math.hypot(cr[i], ci[i]) + mean * 0.05) ** 0.7
    cr[i] *= w
    ci[i] *= w
  }
  fft(cr, ci, true)

  let sum = 0
  let best = -1
  let bestScore = 0
  for (let i = 0; i < lags; i++) {
    sum += cr[i] * cr[i]
    const near = expected === undefined ? 1 : 1 - Math.abs(i - expected) / lags
    if (cr[i] * near > bestScore) {
      bestScore = cr[i] * near
      best = i
    }
  }
  if (best < 0) return null
  let position = best
  if (best > 0 && best < lags - 1) {
    const [l, c, r] = [cr[best - 1], cr[best], cr[best + 1]]
    const curve = l - 2 * c + r
    if (curve < 0) position += (0.5 * (l - r)) / curve
  }
  return { position, confidence: cr[best] / Math.sqrt(sum / lags) }
}

/** Averages down to roughly 8 kHz, which is plenty for sub-millisecond timing. */
export const decimation = (sampleRate: number): number => Math.max(1, Math.round(sampleRate / 8000))

export function decimate(x: Float32Array, factor: number): Float32Array {
  const out = new Float32Array(Math.floor(x.length / factor))
  for (let i = 0; i < out.length; i++) {
    let sum = 0
    for (let j = 0; j < factor; j++) sum += x[i * factor + j]
    out[i] = sum / factor
  }
  return out
}

/** Copy of x[from, from + length), zero outside the array. */
export function slice(x: Float32Array, from: number, length: number): Float32Array {
  const out = new Float32Array(length)
  const a = Math.max(0, from)
  const b = Math.min(x.length, from + length)
  if (b > a) out.set(x.subarray(a, b), a - from)
  return out
}
