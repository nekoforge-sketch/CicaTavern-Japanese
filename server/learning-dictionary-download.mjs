import { createHash } from 'node:crypto'

export async function downloadDictionaryPack({ url, bytes, sha256 }, signal) {
  const response = await fetch(url, { signal })
  if (!response.ok || !response.body) throw new Error('Dictionary download failed: HTTP ' + response.status)
  const buffer = Buffer.allocUnsafe(bytes)
  const hash = createHash('sha256')
  let offset = 0
  for await (const chunk of response.body) {
    if (offset + chunk.byteLength > buffer.length) throw new Error('Dictionary download size changed')
    buffer.set(chunk, offset)
    hash.update(chunk)
    offset += chunk.byteLength
  }
  if (offset !== buffer.length || hash.digest('hex') !== sha256) throw new Error('Dictionary download checksum changed')
  return buffer
}
