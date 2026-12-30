import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import test from 'node:test'
import { chromium } from 'playwright-core'
import { openHost } from './host.mjs'
import { fileQueue } from '../src/file-transfer.js'

const filename = 'DSH-Android.apk'

test('系统分享只发送授权读取结果，失败不阻塞下一笔，停用时取消传输', async () => {
  const lifetime = new AbortController()
  const port = new EventTarget()
  const messages = []
  const waiting = Promise.withResolvers()
  const reply = (id, state) => port.dispatchEvent(new MessageEvent('message', {
    data: JSON.stringify({ id, state }),
  }))
  let request
  port.postMessage = data => {
    if (typeof data === 'string') {
      request = JSON.parse(data)
      messages.push(request)
      if (request.action === 'cancel') return
      if (request.name === 'wait.txt') return waiting.resolve()
      reply('old', 'done')
      reply(request.id, request.name === 'fail.txt' ? 'error' : 'ready')
    } else {
      messages.push(new TextDecoder().decode(data))
      reply(request.id, 'done')
    }
  }
  const enqueue = fileQueue(port, lifetime.signal)
  function source(name) {
    return { name, url: 'file:///never-send-raw-path', read: async signal => {
      assert.equal(signal, lifetime.signal)
      return new Blob(['分享'], { type: 'text/plain' })
    } }
  }
  await assert.rejects(enqueue('save', source('fail.txt')))
  await enqueue('share', source('ok.txt'))
  assert.equal(messages[1].action, 'share')
  assert.equal(messages[1].type, 'text/plain')
  assert.equal(messages[1].size, 6)
  assert.equal('url' in messages[1], false)
  assert.equal(messages[2], '分享')
  const pending = enqueue('save', source('wait.txt'))
  await waiting.promise
  lifetime.abort()
  assert.equal(await pending, 'cancelled')
  assert.deepEqual(messages.at(-1), { action: 'cancel', id: messages.at(-2).id })
})

/** 模拟原生选择器和逐块回执。选择前不给 ready，防止用户尚未确认就开始写入。 */
function attachAndroid() {
  if (window !== window.top) return
  const bridge = new EventTarget()
  const requests = []
  const errors = []
  let active
  let writable = false
  function reply(state) {
    const { id } = active
    writable = state === 'ready'
    if (!writable) active = null
    const event = new MessageEvent('message', { data: JSON.stringify({ id, state }) })
    bridge.dispatchEvent(event)
    bridge.onmessage?.(event)
  }
  bridge.postMessage = data => {
    if (typeof data === 'string') {
      const request = JSON.parse(data)
      if (request.action === 'cancel' && active?.id === request.id) return reply('cancelled')
      if (active) errors.push('上一笔尚未完成就发起新请求')
      active = { ...request, received: 0, chunks: [] }
      requests.push(active)
      return
    }
    if (!writable || !(data instanceof ArrayBuffer)) {
      errors.push('收到未经确认或类型错误的数据')
      return
    }
    writable = false
    active.chunks.push(data.slice(0))
    active.received += data.byteLength
    if (active.received > active.size) errors.push('超过声明的文件长度')
    setTimeout(() => reply(active.received === active.size ? 'done' : 'ready'), 0)
  }
  window.transferProbe = { requests, errors, reply, get busy() { return Boolean(active) } }
  window.dshFileTransfer = bridge
}

async function download(page) {
  await page.getByText(filename, { exact: true }).first().click({ button: 'right' })
  await page.getByRole('menu').last().getByText('Download', { exact: true }).click()
}

async function checkBrowserDownload(page, original) {
  const [file] = await Promise.all([page.waitForEvent('download'), download(page)])
  assert.equal(file.suggestedFilename(), filename)
  assert.ok((await readFile(await file.path())).equals(original), '浏览器应保存原始字节')
  await file.delete()
}

test('真实文件菜单：浏览器下载、Android 取消和分块保存、停用后恢复', { timeout: 90000 }, async t => {
  const host = await openHost([])
  let browser
  t.after(async () => { await browser?.close(); await host.close() })
  // 非整块长度同时覆盖任意二进制内容和短尾块。
  const original = randomBytes(1024 * 1024 + 37)
  await writeFile(join(host.home, filename), original)
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_BIN })
  const errors = []
  async function openFiles(android) {
    const page = await browser.newPage({ isMobile: true, hasTouch: true, viewport: { width: 390, height: 856 },
      userAgent: 'Mozilla/5.0 (Linux; Android 16; Mobile) AppleWebKit/537.36 Chrome/133.0.0.0 Mobile Safari/537.36',
      locale: 'en-US', reducedMotion: 'reduce' })
    page.setDefaultTimeout(10000)
    page.on('pageerror', error => errors.push(error.message))
    if (android) await page.addInitScript(attachAndroid)
    await page.goto(host.url.href)
    if (!android) await page.getByRole('button', { name: 'Continue', exact: true }).click()
    await page.locator('[data-sidebar-right-expand]:visible').first().click()
    await page.getByText('Workspace files', { exact: true }).first().click()
    return page
  }
  const regular = await openFiles(false)
  await checkBrowserDownload(regular, original)

  const phone = await openFiles(true)
  const unexpected = file => errors.push('重复触发浏览器下载：' + file.suggestedFilename())
  phone.on('download', unexpected)
  await download(phone)
  await phone.waitForFunction(() => window.transferProbe.busy)
  const started = phone.getByText('Download started', { exact: true })
  assert.equal(await started.isVisible(), false)
  await phone.evaluate(() => window.transferProbe.reply('cancelled'))
  await download(phone)
  await phone.waitForFunction(() => window.transferProbe.requests.length === 2)
  assert.equal(await started.isVisible(), false)
  const [cancelled, request] = await phone.evaluate(() => window.transferProbe.requests)
  assert.equal(cancelled.received, 0)
  assert.equal(request.action, 'save')
  assert.equal(request.name, filename)
  assert.equal(request.size, original.length)
  await phone.evaluate(() => window.transferProbe.reply('ready'))
  await phone.waitForFunction(() => !window.transferProbe.busy)
  const result = await phone.evaluate(async () => {
    const { chunks } = window.transferProbe.requests[1]
    const hash = await crypto.subtle.digest('SHA-256', await new Blob(chunks).arrayBuffer())
    return { blocks: chunks.length, hash: Array.from(new Uint8Array(hash)), errors: window.transferProbe.errors }
  })
  assert.deepEqual(result.errors, [])
  assert.ok(result.blocks > 1)
  assert.deepEqual(result.hash, [...createHash('sha256').update(original).digest()])
  // 附件页面链接与独立导出共用一个队列。后者的 Blob 在第一笔结束前已被原插件撤销。
  await phone.route('**/test-attachment', route => route.fulfill({ body: 'attachment' }))
  const handled = await phone.evaluate(() => {
    const link = document.createElement('a')
    link.href = 'test-attachment'
    link.download = '附件.txt'
    document.body.append(link)
    link.click()
    link.remove()
    const request = url => !window.dispatchEvent(new CustomEvent('dsh:download', {
      cancelable: true, detail: { url, name: '会话.md' },
    }))
    const url = URL.createObjectURL(new Blob(['导出'], { type: 'text/markdown' }))
    const accepted = request(url)
    URL.revokeObjectURL(url)
    return [accepted, request('https://example.invalid/foreign')]
  })
  assert.deepEqual(handled, [true, false])
  for (const count of [3, 4]) {
    await phone.waitForFunction(n => window.transferProbe.requests.length === n, count)
    await phone.evaluate(() => window.transferProbe.reply('ready'))
  }
  await phone.waitForFunction(() => !window.transferProbe.busy)
  const exports = await phone.evaluate(() => Promise.all(window.transferProbe.requests.slice(2)
    .map(async item => [item.name, await new Blob(item.chunks).text()])))
  assert.deepEqual(exports, [['附件.txt', 'attachment'], ['会话.md', '导出']])
  assert.deepEqual(await phone.evaluate(() => window.transferProbe.errors), [])
  phone.off('download', unexpected)

  // 保留同一 WebView 能力对象，核对插件卸载时确实恢复了 DSH 自己的保存逻辑。
  const desktop = await browser.newPage({ locale: 'en-US' })
  await desktop.goto(host.url.href)
  await desktop.getByRole('button', { name: 'Plugins', exact: true }).click()
  await desktop.locator('[data-plugin-package="@lingsamuel/dsh-mobile"]').getByRole('button').first().click()
  const enabled = desktop.getByRole('switch', { name: 'Enable @lingsamuel/dsh-mobile', exact: true })
  const tools = phone.locator('[data-dsm-tools]').first()
  await tools.waitFor({ state: 'attached' })
  await enabled.click()
  await tools.waitFor({ state: 'detached' })
  await checkBrowserDownload(phone, original)
  assert.equal(await phone.evaluate(() => window.transferProbe.requests.length), 4)
  assert.deepEqual(errors, [])
})
