import assert from 'node:assert/strict'
import test from 'node:test'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { chromium } from 'playwright-core'
import { openHost } from './host.mjs'
import { requestBack } from './back.mjs'

const phone = { hasTouch: true, isMobile: true, userAgent:
  'Mozilla/5.0 (Linux; Android 14; Mobile) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36' }

async function settle(page) {
  await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))))
}

/** 测量输入卡顶部到正文起点，避免把覆盖在滚动容器上的输入区也算作可阅读空间。 */
async function measure(page) {
  return page.evaluate(() => {
    const box = selector => document.querySelector(selector)?.getBoundingClientRect()
    const header = box('header:has([data-conversation-tabs])')
    const card = box('[data-composer-card]')
    const row = document.querySelector('[data-input-scroll] + div')
    const controls = [...row.querySelectorAll('button')].filter(el => el.offsetWidth > 0).map(el => {
      const { x, y, width, height } = el.getBoundingClientRect()
      return { label: el.ariaLabel, x, right: x + width, center: y + height / 2 }
    })
    return {
      header: header?.height, height: card.top - box('[data-conversation-scroll]').top,
      dock: box('[data-composer-dock]').height, controls, width: document.documentElement.scrollWidth,
      inputFont: getComputedStyle(document.querySelector('[data-composer-input]')).fontSize,
    }
  })
}

// 隐藏时也要确认诊断插件确实挂载，避免把插件加载失败误判为隐藏成功。
const launcher = page => page.locator('button[aria-label^="NodeJS inspector and Host CPU captures"]')

/** 检查浮钮已退出布局，且没有透明浮层拦截发送和停止。 */
async function checkInspector(page, primary) {
  await launcher(page).waitFor({ state: 'attached' })
  await settle(page)
  assert.equal(await launcher(page).boundingBox(), null)
  assert.ok(await primary.evaluate(node => {
    const r = node.getBoundingClientRect()
    return node.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2))
  }), await primary.getAttribute('aria-label'))
}

test('实际 DSH Web：手机宽度切换、视图、工具、输入与发送', { timeout: 120000 }, async t => {
  const extras = process.argv.slice(2)
  const inspector = extras.some(path => path.includes('dsh-experimental-inspector-profile'))
  const host = await openHost(extras)
  let browser
  t.after(async () => { await browser?.close(); await host.close() })
  await writeFile(join(host.home, 'mobile-reference.txt'), '')
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_BIN })
  const errors = []
  async function visit(mobile) {
    const page = await browser.newPage({ viewport: { width: 390, height: 745 },
      ...(mobile ? phone : {}), locale: 'en-US', reducedMotion: 'reduce' })
    page.setDefaultTimeout(10000)
    page.on('pageerror', error => errors.push(error.message))
    await page.goto(host.url.href)
    if (mobile) await page.getByRole('button', { name: 'Continue', exact: true }).click()
    await page.locator('[data-composer-card][data-composer-session]').first().waitFor()
    await settle(page)
    return page
  }
  const page = await visit(true)
  const editor = page.locator('[data-composer-input][contenteditable=true]:visible').first()
  const tools = page.locator('[data-dsm-tools] > button').first()
  const button = name => page.getByRole('button', { name, exact: true }).first()
  await tools.waitFor()
  // 首次查询会异步建立索引。等候选就绪后再返回，避免只关闭尚未加载的菜单外壳。
  const menu = page.locator('[data-trigger-menu]')
  const candidate = menu.getByText('mobile-reference.txt', { exact: true }).first()
  await editor.click()
  await page.keyboard.insertText('@mobile-ref')
  await candidate.waitFor()
  assert.equal(await requestBack(page), true)
  await menu.waitFor({ state: 'hidden' })
  assert.equal(await editor.innerText(), '@mobile-ref')
  // 接着输入应重新触发联想，Enter 选中文件而非插入换行。
  await page.keyboard.insertText('erence')
  assert.equal(await editor.innerText(), '@mobile-reference')
  await candidate.waitFor()
  await editor.press('Enter')
  await menu.waitFor({ state: 'hidden' })
  assert.match(await editor.innerText(), /mobile-reference\.txt/)
  // 引用节点挂载后编辑器会恢复选区。等渲染结束再开始下一项换行测试。
  await settle(page)
  await editor.fill('检查连接')
  assert.equal(await editor.innerText(), '检查连接')
  await editor.press('Enter')
  await page.keyboard.insertText('第二行')
  await settle(page)
  assert.equal(await editor.innerText(), '检查连接\n第二行')
  if (inspector) await checkInspector(page, button('Send message'))
  await button('Send message').click()
  await button('Stop generating').waitFor()
  await page.locator('[data-dsm-header]').waitFor()
  await page.locator('[data-conversation-scroll]').getByText('检查连接 第二行', { exact: true }).first().waitFor()
  // 无弹层的返回必须交还客户端。连续两次 Escape 会误停正在生成的消息。
  await editor.click()
  const escapeCount = await page.evaluateHandle(() => {
    let count = 0
    const record = event => { if (event.key === 'Escape') count++ }
    window.addEventListener('keydown', record, true)
    return () => { window.removeEventListener('keydown', record, true); return count }
  })
  assert.equal(await requestBack(page), false)
  assert.equal(await requestBack(page), false)
  assert.equal(await escapeCount.evaluate(read => read()), 0)
  await escapeCount.dispose()
  await button('Stop generating').waitFor()
  await settle(page)
  await editor.click()
  await page.keyboard.insertText('排队前')
  await editor.press('Enter')
  await page.keyboard.insertText('继续编辑')
  assert.equal(await editor.innerText(), '排队前\n继续编辑')
  assert.equal(await page.locator('[data-queue-dock]').count(), 0)
  await editor.press('Control+a')
  await editor.press('Backspace')
  const sizes = {}
  for (const width of [360, 390, 430, 767]) {
    await page.setViewportSize({ width, height: 745 })
    await settle(page)
    const m = await measure(page)
    sizes[width] = m.height
    assert.ok(m.header <= 50 && m.header >= 40)
    assert.equal(m.dock, 0)
    assert.equal(m.inputFont, '16px')
    assert.equal(m.width, width)
    const centers = m.controls.map(b => b.center)
    assert.ok(Math.max(...centers) - Math.min(...centers) <= 2, JSON.stringify(m.controls))
    assert.ok(m.controls.every(b => b.x >= 0 && b.right <= width))
    assert.ok(m.controls.some(b => b.label === 'Stop generating'))
    if (inspector) await checkInspector(page, button('Stop generating'))
  }
  t.diagnostic(JSON.stringify(sizes))
  await page.setViewportSize({ width: 390, height: 745 })
  await button('Stop generating').click()
  await button('Send message').waitFor()
  await button('Session actions').click()
  await button('More actions').waitFor()
  const title = page.locator('header nav').first()
  assert.ok((await button('More actions').boundingBox()).y > (await title.boundingBox()).y)
  assert.equal(await requestBack(page), true)
  await button('More actions').waitFor({ state: 'hidden' })
  await page.locator('[data-dsm-header] button').first().click()
  await page.getByRole('tab', { name: 'Trajectory' }).click()
  await page.getByRole('button', { name: /Switch view · Trajectory/ }).click()
  await page.getByRole('tab', { name: 'Chat' }).click()
  await page.getByRole('button', { name: /Switch view · Chat/ }).waitFor()
  await tools.click()
  await page.locator('[data-slot="conversation.input.permission"] button').first().waitFor()
  assert.ok((await measure(page)).dock > 0)
  if (inspector) {
    const send = button('Send message')
    await checkInspector(page, send)
    await page.setViewportSize({ width: 360, height: 456 })
    await checkInspector(page, send)
    await page.setViewportSize({ width: 390, height: 745 })
  }
  assert.equal(await page.locator('[data-dsm-terminal]').count(), extras.some(s => s.includes('global-terminal')) ? 1 : 0)
  await tools.click()
  const upload = page.locator('[data-composer-card] input[type=file]').first()
  await upload.setInputFiles({ name: 'test.png', mimeType: 'image/png',
    buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==', 'base64') })
  const attachments = page.locator('[data-slot="conversation.input.attachments"]')
  await attachments.locator('button').first().waitFor()
  await tools.click()
  await attachments.locator('button').first().waitFor()
  await tools.click()
  await page.locator('[data-slot="conversation.input.model"] button').first().click()
  await page.locator('[data-model-menu]').waitFor()
  assert.equal(await requestBack(page), true)
  await page.locator('[data-model-menu]').waitFor({ state: 'hidden' })
  await editor.click()
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('Input.imeSetComposition', { text: '草稿', selectionStart: 2, selectionEnd: 2 })
  await editor.dispatchEvent('keydown', { key: 'Enter', isComposing: true, keyCode: 229, bubbles: true })
  await cdp.send('Input.insertText', { text: '草稿' })
  await page.keyboard.insertText('保留')
  assert.match(await editor.textContent(), /草稿保留/)
  for (const width of [768, 1280, 390]) {
    await page.setViewportSize({ width, height: 745 })
    await tools.waitFor({ state: width === 390 ? 'visible' : 'detached' })
    await settle(page)
    assert.match(await editor.textContent(), /草稿保留/)
    assert.ok(await editor.evaluate(el => el === document.activeElement))
    if (width >= 768) assert.ok((await measure(page)).header >= 76)
    if (inspector) assert.equal(await launcher(page).isVisible(), width >= 768)
  }
  await attachments.getByRole('button', { name: 'Remove image test.png' }).click()
  for (const modifier of ['Control', 'Meta']) {
    await editor.click()
    await page.keyboard.insertText(modifier)
    await editor.press(modifier + '+Enter')
    await button('Stop generating').waitFor()
    await button('Stop generating').click()
    await button('Send message').waitFor()
  }
  const desktop = await visit(false)
  assert.equal(await desktop.locator('[data-dsm-tools], [data-dsm-header]').count(), 0)
  if (inspector) await launcher(desktop).waitFor()
  const desktopInput = desktop.locator('[data-composer-input]:visible').first()
  await desktopInput.click()
  await desktop.keyboard.insertText('桌面发送')
  await desktopInput.press('Enter')
  await desktop.getByRole('button', { name: 'Stop generating', exact: true }).first().waitFor()
  await button('Open sidebar').click()
  const drawer = page.locator('[data-shortcut-modal=sidebar][aria-modal=true]')
  await drawer.waitFor()
  const footer = await drawer.getByRole('button', { name: 'Account menu' }).boundingBox()
  assert.ok(footer.y > 650)
  await drawer.getByRole('button', { name: 'Account menu' }).click()
  const settings = page.getByRole('menuitem', { name: 'Settings', exact: true })
  await settings.waitFor()
  assert.equal(await requestBack(page), true)
  await settings.waitFor({ state: 'hidden' })
  assert.ok(await drawer.isVisible())
  assert.equal(await requestBack(page), true)
  await drawer.waitFor({ state: 'hidden' })
  await tools.click()
  assert.equal(await requestBack(page), true)
  await page.locator('[data-dsm-tools="false"]').waitFor()
  assert.equal(await requestBack(page), false)
  // 从另一个窗口切换插件。停用后面对同一个 DSH 抽屉，网页不应继续吞掉系统返回。
  await desktop.setViewportSize({ width: 1280, height: 800 })
  await desktop.getByRole('button', { name: 'Plugins', exact: true }).click()
  const entry = desktop.locator('[data-plugin-package="@lingsamuel/dsh-mobile"]')
  await entry.getByRole('button').first().click()
  const enabled = desktop.getByRole('switch', { name: 'Enable @lingsamuel/dsh-mobile', exact: true })
  await enabled.click()
  await tools.waitFor({ state: 'detached' })
  if (inspector) await launcher(page).waitFor()
  await button('Open sidebar').click()
  await drawer.waitFor()
  assert.equal(await requestBack(page), false)
  assert.ok(await drawer.isVisible())
  await enabled.click()
  await tools.waitFor()
  if (inspector) await launcher(page).waitFor({ state: 'hidden' })
  assert.equal(await requestBack(page), true)
  await drawer.waitFor({ state: 'hidden' })
  if (inspector) {
    // 从宽屏返回手机布局时，原生菜单也不能留在浮层中。
    await page.setViewportSize({ width: 768, height: 745 })
    await launcher(page).click()
    const captures = page.getByText('Captured stalls', { exact: true })
    await captures.waitFor()
    await page.setViewportSize({ width: 390, height: 745 })
    await tools.waitFor()
    await captures.waitFor({ state: 'hidden' })
  }
  assert.deepEqual(errors, [])
})
