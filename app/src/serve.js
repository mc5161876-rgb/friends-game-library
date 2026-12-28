// Serves a downloaded game to its window, at game://name/.
import { open, stat } from 'node:fs/promises'
import { Readable } from 'node:stream'

const TYPES = {
  html: 'text/html; charset=utf-8', htm: 'text/html; charset=utf-8', css: 'text/css; charset=utf-8',
  js: 'text/javascript; charset=utf-8', mjs: 'text/javascript; charset=utf-8', json: 'application/json', map: 'application/json',
  wasm: 'application/wasm', txt: 'text/plain; charset=utf-8', md: 'text/plain; charset=utf-8', xml: 'application/xml', csv: 'text/csv',
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', avif: 'image/avif', svg: 'image/svg+xml', ico: 'image/x-icon',
  mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg', m4a: 'audio/mp4', flac: 'audio/flac', mp4: 'video/mp4', webm: 'video/webm',
  woff: 'font/woff', woff2: 'font/woff2', ttf: 'font/ttf', otf: 'font/otf', glb: 'model/gltf-binary', gltf: 'model/gltf+json',
}
export const typeOf = (path) => TYPES[path.split('.').pop().toLowerCase()] ?? 'application/octet-stream'

export async function sendFile(file, type, request) {
  const { size } = await stat(file)
  const headers = { 'content-type': type, 'accept-ranges': 'bytes', 'cache-control': 'no-cache' }
  let start = 0
  let end = size - 1
  let status = 200
  // Sound and video ask for part of a file when the player skips around.
  const range = request.headers.get('range')?.match(/^bytes=(\d*)-(\d*)$/)
  if (range && (range[1] || range[2])) {
    if (range[1]) {
      start = Number(range[1])
      if (range[2]) end = Math.min(end, Number(range[2]))
    } else start = Math.max(0, size - Number(range[2]))
    if (start > end) return new Response(null, { status: 416, headers: { 'content-range': `bytes */${size}` } })
    status = 206
    headers['content-range'] = `bytes ${start}-${end}/${size}`
  }
  headers['content-length'] = String(size ? end - start + 1 : 0)
  if (request.method === 'HEAD' || !size) return new Response(null, { status, headers })
  const handle = await open(file)
  return new Response(Readable.toWeb(handle.createReadStream({ start, end })), { status, headers })
}

export async function sendGameFile(library, slug, game, request) {
  const url = new URL(request.url)
  if (url.hostname !== slug || !['GET', 'HEAD'].includes(request.method)) return new Response('Not found', { status: 404 })
  let path
  try {
    path = decodeURIComponent(url.pathname).slice(1)
  } catch {
    return new Response('Bad address', { status: 400 })
  }
  if (!path || path.endsWith('/')) path += 'index.html'
  const file = Object.hasOwn(game.files, path) ? game.files[path] : null
  if (!file) return new Response('Not found', { status: 404 })
  return sendFile(file.local ?? library.filePath(file.hash), typeOf(path), request)
}
