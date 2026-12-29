import assert from 'node:assert/strict'
import test from 'node:test'
import { chromium } from 'playwright-core'
import { openHost } from './host.mjs'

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

/** 悬浮入口不能挡住编辑器和操作行。实际命中测试还可发现透明祖先吞掉点击。 */
async function checkInspector(page, primary) {
  const launcher = page.getByRole('button', { name: /^NodeJS inspector and Host CPU captures/ })
  await launcher.waitFor()
  await settle(page)
  const [button, seat] = await Promise.all([launcher.boundingBox(), page.locator('[data-composer-seat]:visible').first().boundingBox()])
  assert.ok(button.y >= 0 && button.y + button.height <= seat.y, JSON.stringify({ button, seat }))
  for (const control of [primary, launcher]) {
    assert.ok(await control.evaluate(node => {
      const r = node.getBoundingClientRect()
      return node.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2))
    }), await control.getAttribute('aria-label'))
  }
}

test('实际 DSH Web：手机宽度切换、视图、工具、输入与发送', { timeout: 120000 }, async t => {
  const extras = process.argv.slice(2)
  const inspector = extras.some(path => path.includes('dsh-experimental-inspector-profile'))
  const host = await openHost(extras)
  let browser
  t.after(async () => { await browser?.close(); await host.close() })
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
  await editor.click()
  await page.keyboard.insertText('检查连接')
  await button('Send message').click()
  await button('Stop generating').waitFor()
  await page.locator('[data-dsm-header]').waitFor()
  await settle(page)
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
  await button('Session actions').click()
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
    buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=', 'base64') })
  const attachments = page.locator('[data-slot="conversation.input.attachments"]')
  await attachments.locator('button').first().waitFor()
  await tools.click()
  await attachments.locator('button').first().waitFor()
  await tools.click()
  await page.locator('[data-slot="conversation.input.model"] button').first().click()
  await page.locator('[data-model-menu]').waitFor()
  await page.keyboard.press('Escape')
  await editor.click()
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('Input.imeSetComposition', { text: '草稿', selectionStart: 2, selectionEnd: 2 })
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
  }
  const desktop = await visit(false)
  assert.equal(await desktop.locator('[data-dsm-tools], [data-dsm-header]').count(), 0)
  await button('Open sidebar').click()
  const drawer = page.locator('[data-shortcut-modal=sidebar][aria-modal=true]')
  await drawer.waitFor()
  const footer = await drawer.getByRole('button', { name: 'Account menu' }).boundingBox()
  assert.ok(footer.y > 650)
  await drawer.locator('[data-sidebar-toggle]').click()
  assert.deepEqual(errors, [])
})
