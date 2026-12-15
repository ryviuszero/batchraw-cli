import { openAsBlob, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { parentPort, workerData } from 'node:worker_threads'
import { unpack } from './engines/unpack'

const require = createRequire(import.meta.url)

async function main() {
  if (!parentPort) throw new Error('unpack-worker must run inside a Node worker_thread')
  const filePath = String(workerData)
  const wasmPath = require.resolve('libraw-wasm/dist/libraw.wasm')
  const wasmBytes = readFileSync(wasmPath)
  const blob = await openAsBlob(filePath)
  const result = await unpack(blob, wasmBytes)
  const transfer: ArrayBuffer[] =
    'rgb' in result && result.rgb
      ? [result.rgb.data.buffer]
      : 'frame' in result && result.frame
        ? [result.frame.data.buffer]
        : []
  parentPort.postMessage(result, transfer)
}

main().catch((err) => {
  if (parentPort) {
    parentPort.postMessage({ __error: err instanceof Error ? err.message : String(err) })
  } else {
    throw err
  }
})
