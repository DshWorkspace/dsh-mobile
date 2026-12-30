import { fileQueue } from './file-transfer.js'

function downloadable(href) {
  const url = new URL(href, document.baseURI)
  return url.origin === location.origin && ['https:', 'http:', 'blob:'].includes(url.protocol)
}

/** 沿用文件所属插件的授权读取。网页临时导出链接可能马上撤销，要在本次事件内开始读取。 */
function original(source, signal) {
  if (source.read) return source
  const url = new URL(source.url, document.baseURI)
  const read = async () => {
    const response = await fetch(url, { signal, credentials: 'same-origin', referrerPolicy: 'no-referrer' })
    if (!response.ok) throw new Error('Original file unavailable')
    return response.blob()
  }
  const blob = url.protocol === 'blob:' ? read() : null
  blob?.catch(() => {})
  return {
    ...source, name: source.name || (blob ? 'download' : decodeURIComponent(url.pathname.split('/').pop())),
    read: () => blob || read(),
  }
}

/** 保存入口在 DSH 0.4 中已被原生菜单捕获，适配同一实例，保留桌面与普通浏览器的行为。 */
export function installFiles(ctx, label) {
  const port = window.dshFileTransfer
  if (!port || window !== window.top) return
  const lifetime = new AbortController()
  const { signal } = lifetime
  const enqueue = fileQueue(port, signal)
  const actions = ctx.fileActions
  const previous = Object.getOwnPropertyDescriptor(actions, 'save')
  // DSH 的 saved.path 只适用于 Host 桌面。选择器真正接受写入后才通知下载已发起。
  const save = source => new Promise((resolve, reject) => {
    enqueue('save', original(source, signal), () => resolve({ status: 'requested' }))
      .then(status => resolve({ status }), reject)
  })
  Object.defineProperty(actions, 'save', { value: save, configurable: true })
  ctx.provide('mobileFiles', {
    async share(source) { await enqueue('share', original(source, signal)) },
  })

  function download(event, source) {
    if (event.defaultPrevented || !downloadable(source.url)) return
    event.preventDefault()
    save(source).catch(() => {
      if (!signal.aborted) ctx.contextMenus.notify(label('downloadFailed'), false)
    })
  }
  // 已挂载的附件链接保留 download 中的真实名称。未挂载的导出由 WebView 通知。
  document.addEventListener('click', event => {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
    const link = event.target.closest?.('a[download][href]')
    if (link) download(event, { name: link.download, url: link.href })
  }, { signal })
  window.addEventListener('dsh:download', event => download(event, event.detail), { signal })
  return () => {
    lifetime.abort()
    if (Object.getOwnPropertyDescriptor(actions, 'save')?.value !== save) return
    if (previous) Object.defineProperty(actions, 'save', previous)
    else Reflect.deleteProperty(actions, 'save')
  }
}
