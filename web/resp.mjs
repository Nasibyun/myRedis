import net from 'node:net'
import { once } from 'node:events'

export function encode(args) {
  return (
    '*' +
    args.length +
    '\r\n' +
    args.map((s) => '$' + Buffer.byteLength(s) + '\r\n' + s + '\r\n').join('')
  )
}

function decode(data, start = 0) {
  const end = data.indexOf('\r\n', start)
  if (end < 0) return
  const type = String.fromCharCode(data[start])
  const text = data.toString('utf8', start + 1, end)
  let next = end + 2
  if (type === '+' || type === '-') return { value: text, next, type }
  if (type === ':') return { value: text, next, type } // preserve signed 64-bit values
  const n = Number(text)
  if (!Number.isSafeInteger(n) || n < -1) throw Error('Invalid frame length')
  if (n === -1) return { value: null, next, type }
  if (type === '$') {
    if (data.length < next + n + 2) return
    return { value: data.toString('utf8', next, next + n), next: next + n + 2, type }
  }
  if (type !== '*') throw Error('Invalid frame type')
  const value = []
  for (let i = 0; i < n; ++i) {
    const item = decode(data, next)
    if (!item) return
    value.push({ type: item.type, value: item.value })
    next = item.next
  }
  return { value, next, type }
}

// Exactly one in-flight pipeline per session. Never reuse a stream after
// a timeout or a short response, as the next reply might be misattributed.
export async function connect(port, password) {
  const socket = net.createConnection({ host: '127.0.0.1', port })
  socket.setNoDelay(true)
  socket.setTimeout(3000, () => socket.destroy())
  await once(socket, 'connect')
  socket.on('error', () => socket.destroy())
  socket.setTimeout(0)
  function send(commands) {
    return new Promise((resolve, reject) => {
      if (socket.destroyed) return reject(Error('Session closed'))
      const frames = commands.map(encode)
      const replies = []
      let data = Buffer.alloc(0)
      const timer = setTimeout(() => socket.destroy(), 3000)
      function cleanup() {
        clearTimeout(timer)
        socket.off('data', read)
        socket.off('close', close)
      }
      function close() {
        cleanup()
        reject(Error('Engine disconnected'))
      }
      function read(chunk) {
        data = Buffer.concat([data, chunk])
        try {
          while (data.length) {
            const item = decode(data)
            if (!item) return
            const { type, value, next } = item
            replies.push({
              type,
              value,
              request: frames[replies.length],
              reply: data.toString('utf8', 0, next),
            })
            data = data.subarray(next)
          }
          if (replies.length === frames.length) {
            cleanup()
            resolve(replies)
          }
        } catch {
          socket.destroy()
        }
      }
      socket.on('data', read)
      socket.once('close', close)
      socket.write(frames.join(''))
    })
  }
  const [auth] = await send([['AUTH', password]])
  if (auth.type !== '+') {
    socket.destroy()
    throw Error('Auth failed')
  }
  return { socket, send }
}
