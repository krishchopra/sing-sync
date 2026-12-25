import { MIC_CONSTRAINTS } from '../sync/index.ts'

/**
 * Phone-call processing treats singing and music as noise, so it stays off for singing.
 * That needs headphones. Without them, echo cancellation is the lesser evil.
 */
export function openMic(headphones: boolean, deviceId?: string) {
  return navigator.mediaDevices.getUserMedia({
    audio: {
      ...(deviceId && { deviceId: { exact: deviceId } }),
      ...MIC_CONSTRAINTS,
      echoCancellation: !headphones,
    },
  })
}

export function openCamera() {
  return navigator.mediaDevices.getUserMedia({
    video: { width: { ideal: 960 }, height: { ideal: 720 }, frameRate: { ideal: 30 }, facingMode: 'user' },
  })
}

export function micProblem(error: unknown): string {
  if (!window.isSecureContext) return 'Browsers only allow the microphone on https pages. Open the https version of this link.'
  const name = (error as DOMException)?.name
  if (name === 'NotAllowedError') return 'Your browser is blocking the microphone. Allow it from the address bar, then try again.'
  if (name === 'NotFoundError') return 'No microphone found. Plug one in, then try again.'
  if (name === 'NotReadableError') return 'Another app is using your microphone. Close it, then try again.'
  return 'The microphone could not be opened. Check it is connected, then try again.'
}
