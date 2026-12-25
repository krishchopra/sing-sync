/**
 * Browsers tune calls for speech: they duck music, gate held notes and chase echoes. All of that is off,
 * which is why both singers need headphones.
 */
export const MIC_CONSTRAINTS: MediaTrackConstraints = {
  echoCancellation: false,
  noiseSuppression: false,
  autoGainControl: false,
  channelCount: 1,
}

/**
 * Asks for music quality from Opus: stereo, a high bitrate, and no pauses in silence. The settings
 * tell the other side how to encode, so apply this to the description passed to setRemoteDescription.
 */
export function tuneOpusSdp(sdp: string): string {
  const payload = /a=rtpmap:(\d+) opus\/48000/i.exec(sdp)?.[1]
  if (!payload) return sdp
  const wanted = { stereo: '1', 'sprop-stereo': '1', maxaveragebitrate: '160000', usedtx: '0', useinbandfec: '1' }
  const line = new RegExp(`a=fmtp:${payload} (.*)`)
  const existing = line.exec(sdp)?.[1].trim() ?? ''
  const params = new Map(existing.split(';').filter(Boolean).map((p) => p.trim().split('=') as [string, string]))
  for (const [k, v] of Object.entries(wanted)) params.set(k, v)
  const fmtp = `a=fmtp:${payload} ${[...params].map(([k, v]) => `${k}=${v}`).join(';')}`
  return existing
    ? sdp.replace(line, fmtp)
    : sdp.replace(new RegExp(`(a=rtpmap:${payload} [^\r\n]*)`, 'i'), `$1\r\n${fmtp}`)
}

/**
 * The listener never notices how late the mix is, only whether it is steady. A deeper buffer stops the
 * browser from speeding up and slowing down the music to chase the network. While talking, the
 * browser's own choice keeps the conversation quick.
 */
export function steadyPlayback(pc: RTCPeerConnection | null, steady: boolean): void {
  for (const r of pc?.getReceivers() ?? []) {
    if (r.track.kind === 'audio' && 'jitterBufferTarget' in r) r.jitterBufferTarget = steady ? 240 : null
  }
}
