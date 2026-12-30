// WebView 是消息通道，不把整份附件编码成字符串。上块写入成功后才读下一块。
const chunkSize = 256 * 1024

/** 每次传输只有一个在途消息。窗口换页、插件停用时取消对应的系统请求。 */
async function sendFile(port, action, blob, name, type, signal, accepted) {
  const id = crypto.getRandomValues(new Uint32Array(4)).join('-')
  let receive
  const reply = event => {
    const message = JSON.parse(event.data)
    if (message.id === id) receive(message.state)
  }
  const cancel = () => {
    receive('cancelled')
    port.postMessage(JSON.stringify({ action: 'cancel', id }))
  }
  const send = data => new Promise(resolve => {
    signal.throwIfAborted()
    receive = resolve
    port.postMessage(data)
  })
  port.addEventListener('message', reply)
  signal.addEventListener('abort', cancel, { once: true })
  let state
  try {
    state = await send(JSON.stringify({ action, id, name, type, size: blob.size }))
    let offset = 0
    if (state === 'ready') accepted?.()
    while (state === 'ready' && offset < blob.size) {
      const bytes = await blob.slice(offset, offset + chunkSize).arrayBuffer()
      state = await send(bytes)
      offset += bytes.byteLength
    }
    if (state === 'cancelled') return 'cancelled'
    if (state !== 'done' || offset !== blob.size) throw new Error('File transfer failed')
    return 'requested'
  } catch (error) {
    // error 是原生端已结束的请求。只有网页自身中途失败才需要通知它释放文件。
    if (!signal.aborted && state !== 'error') cancel()
    throw error
  } finally {
    signal.removeEventListener('abort', cancel)
    port.removeEventListener('message', reply)
  }
}

/** 文件菜单多选时会同时请求多次下载。系统选择器和写入任务按点击顺序串行执行。 */
export function fileQueue(port, signal) {
  let tail = Promise.resolve()
  return (action, source, accepted) => {
    const job = tail.then(async () => {
      signal.throwIfAborted()
      const blob = await source.read(signal)
      signal.throwIfAborted()
      return sendFile(port, action, blob, source.name || 'download',
        blob.type || source.mediaType || 'application/octet-stream', signal, accepted)
    })
    tail = job.catch(() => {})
    return job
  }
}
