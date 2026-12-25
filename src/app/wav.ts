export function encodeWav(buffer: AudioBuffer): Blob {
  const { numberOfChannels: channels, length, sampleRate } = buffer
  const view = new DataView(new ArrayBuffer(44 + length * channels * 2))
  const text = (at: number, s: string) => [...s].forEach((c, i) => view.setUint8(at + i, c.charCodeAt(0)))
  text(0, 'RIFF')
  view.setUint32(4, view.byteLength - 8, true)
  text(8, 'WAVEfmt ')
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true)
  view.setUint16(22, channels, true)
  view.setUint32(24, sampleRate, true)
  view.setUint32(28, sampleRate * channels * 2, true)
  view.setUint16(32, channels * 2, true)
  view.setUint16(34, 16, true)
  text(36, 'data')
  view.setUint32(40, view.byteLength - 44, true)
  const data = Array.from({ length: channels }, (_, i) => buffer.getChannelData(i))
  let at = 44
  for (let i = 0; i < length; i++)
    for (const c of data) {
      view.setInt16(at, Math.max(-1, Math.min(1, c[i])) * 32767, true)
      at += 2
    }
  return new Blob([view.buffer], { type: 'audio/wav' })
}
