import { BLOCK } from './recording.ts'

/** Runs on the audio thread. Stamps every block with its exact frame, so timing never depends on the page. */
const source = `
registerProcessor('sing-sync-capture', class extends AudioWorkletProcessor {
  constructor() { super(); this.fresh() }
  fresh() { this.mic = new Float32Array(${BLOCK}); this.remote = new Float32Array(${BLOCK}) }
  process(inputs) {
    const at = currentFrame % ${BLOCK}
    if (inputs[0][0]) this.mic.set(inputs[0][0], at)
    if (inputs[1][0]) this.remote.set(inputs[1][0], at)
    if (at + 128 === ${BLOCK}) {
      this.port.postMessage({ frame: currentFrame - at, mic: this.mic, remote: this.remote }, [this.mic.buffer, this.remote.buffer])
      this.fresh()
    }
    return true
  }
})`

export interface CapturedBlock {
  frame: number
  mic: Float32Array
  remote: Float32Array
}

export async function createCapture(context: AudioContext, onBlock: (b: CapturedBlock) => void): Promise<AudioWorkletNode> {
  const url = URL.createObjectURL(new Blob([source], { type: 'text/javascript' }))
  try {
    await context.audioWorklet.addModule(url)
  } finally {
    URL.revokeObjectURL(url)
  }
  const node = new AudioWorkletNode(context, 'sing-sync-capture', {
    numberOfInputs: 2,
    numberOfOutputs: 1,
    channelCount: 1,
    channelCountMode: 'explicit',
  })
  node.port.onmessage = (e: MessageEvent<CapturedBlock>) => onBlock(e.data)
  node.connect(context.destination) // Silent, but keeps it running.
  return node
}
