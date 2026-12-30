import assert from 'node:assert/strict'
import { appendFile, writeFile } from 'node:fs/promises'
import { dirname, resolve, join } from 'node:path'
import test from 'node:test'
import { nativeRpc } from '../../DSH_ChatGPT/test/support/codex-rpc.mjs'
import { openWeb } from '../../dsh-orchestrator/test/fixture.mjs'
import { requestBack } from './back.mjs'
import terminal from '../../dsh-global-terminal/package.json' with { type: 'json' }
import { installPlugins } from './host.mjs'

const id = '019c9be0-8500-7447-a6a0-807b09af8ac5'
const suggestion = '我想继续检查移动端的聊天体验，尤其是长文字输入预测、工作目录和速度开关能不能在同一个页面里正常使用。'
const fast = { id: 'priority', name: 'Fast', description: 'faster' }
// DSH 的原生模型列表在超过四个选项时提供搜索。
const models = [
  { model: 'gpt-test', displayName: 'Test Model', isDefault: true, defaultReasoningEffort: 'medium',
    supportedReasoningEfforts: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent']
      .map(reasoningEffort => ({ reasoningEffort })),
    serviceTiers: [fast] },
  { model: 'plain', displayName: 'Plain', supportedReasoningEfforts: [] },
  { model: 'fixed', displayName: 'Fixed', defaultReasoningEffort: 'high', supportedReasoningEfforts: [{ reasoningEffort: 'high' }] },
  ...['xhigh', 'max'].map(top => ({
    model: 'top-' + top, displayName: 'Top ' + top, defaultReasoningEffort: 'high',
    supportedReasoningEfforts: [{ reasoningEffort: 'high' }, { reasoningEffort: top }],
  })),
  { model: 'multi', displayName: 'Multi', serviceTiers: [fast, { id: 'ultrafast', name: 'Ultra Fast' }] },
  { model: 'long', displayName: 'Long Model Name for Compact Mobile Screens' },
]
const mobileModel = '[data-codex-mobile-model]'
const modelButton = '[data-slot="conversation.input.model"] button[aria-haspopup="menu"]'

/** 使用现有 Codex RPC 和 Orchestrator 离线夹具，完整装配 DSH 插件，避免读取个人会话。 */
async function start(t, records, reply = '移动端会话验证。') {
  const cwd = resolve('.runtime')
  const now = Math.floor(Date.now() / 1000)
  const turn = { id: 't1', status: 'completed', items: [
    { type: 'userMessage', id: 'u', content: [{ type: 'text', text: '检查移动端排版' }] },
    { type: 'agentMessage', id: 'a', text: reply },
  ] }
  const thread = { id, cwd, projectId: 'proj', model: 'gpt-test', reasoningEffort: 'medium', name: '移动端适配验证', preview: 'Layout',
    modelProvider: 'openai', source: 'cli', status: { type: 'idle' }, createdAt: now, updatedAt: now, turns: [turn] }
  // Codex 的 thread/read 没有速度，只有 resume 返回完整设置。
  let serviceTier = 'default'
  const { socketPath, calls } = await nativeRpc(t, async (method, params) => {
    switch (method) {
      case 'project/list': return { data: [{ id: 'proj', name: 'Mobile Test', roots: [{ path: cwd }] }] }
      case 'thread/loaded/list': return { data: [id] }
      case 'thread/list': return { data: params.archived || params.parentThreadId ? [] : [thread] }
      case 'thread/read': return { thread }
      case 'thread/resume': return { thread, model: thread.model, reasoningEffort: thread.reasoningEffort, serviceTier, modelProvider: 'openai', cwd }
      case 'thread/settings/update':
        if (params.model) thread.model = params.model
        if (params.effort) thread.reasoningEffort = params.effort
        if (params.serviceTier) serviceTier = params.serviceTier
        return {}
      case 'thread/turns/list': return { data: [turn] }
      case 'modelProvider/list': return { data: [{ id: 'openai', name: 'OpenAI' }] }
      case 'model/list': return { data: models }
      case 'config/read': return { config: { model: 'gpt-test' }, origins: {} }
      case 'account/read': return { account: null, requiresOpenaiAuth: false }
      default: return { data: [], items: [], requests: [], queue: [], nextCursor: null }
    }
  })
  if (records) {
    thread.path = join(dirname(socketPath), 'rollout.jsonl')
    await writeFile(thread.path, records)
  }
  process.env.REVIEW_CODEX_SOCKET = socketPath
  const web = await openWeb(true)
  t.after(() => web.close())
  const { home, agents } = web
  installPlugins(home, 'review', [
    `../dsh-global-terminal/artifacts/${terminal.name}-${terminal.version}.tgz`, '../dsh-mobile-gesture',
  ])
  await writeFile(join(agents, 'web-predictions.json'), JSON.stringify({
    predictions: { [id]: { turnId: turn.id, text: suggestion, updatedAt: Date.now() } },
  }))
  return { ...web, calls, rollout: thread.path }
}

async function skin(web, mobile, deviceScaleFactor = 1) {
  const context = await web.context.browser().newContext({
    viewport: { width: 360, height: 745 }, deviceScaleFactor, hasTouch: mobile, isMobile: mobile, locale: 'zh-CN',
    ...(mobile && { userAgent: 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/131.0.0.0 Mobile Safari/537.36' }),
    storageState: await web.context.storageState(),
  })
  const page = await context.newPage()
  page.setDefaultTimeout(10000)
  page.on('pageerror', error => web.errors.push(error.message))
  await page.addInitScript(sessionId => localStorage.setItem('dsh.codex.sessions.current', JSON.stringify({ sessionId })), id)
  await page.goto(new URL('/?mode=codex', web.url).href)
  const next = page.getByRole('button', { name: /^(Continue|继续)$/ })
  if (await next.count()) await next.click()
  await page.getByText(suggestion, { exact: false }).first().waitFor()
  await page.locator(modelButton).last().waitFor()
  return page
}

function availableHeight(page) {
  return page.evaluate(() => document.querySelector('[data-composer-card]').getBoundingClientRect().top -
    document.querySelector('[data-conversation-scroll]').getBoundingClientRect().top)
}

/** 按实际文字范围测量，避免把铺满整行的按钮或文字容器误当成已居中的内容。 */
function textBounds(label) {
  return label.evaluate(element => {
    const range = document.createRange()
    range.selectNodeContents(element)
    return range.getBoundingClientRect().toJSON()
  })
}

/** 菜单从锚点展开，等本轮有限动画结束后再读取文字或发送绝对触点。 */
async function settle(element) {
  await element.evaluate(node => Promise.allSettled(node.getAnimations({ subtree: true })
    .filter(animation => Number.isFinite(animation.effect.getComputedTiming().endTime))
    .map(animation => animation.finished)))
}

/** 只记录填色区实际绘制的星点，避免把背景渐变或手柄光点当成轨道动画。 */
function particleMotion(menu, duration = 600) {
  return menu.locator('[data-codex-effort-fill] canvas').evaluate(async (canvas, duration) => {
    const ctx = canvas.getContext('2d')
    const { arc } = ctx
    const frames = []
    const start = await new Promise(requestAnimationFrame)
    ctx.arc = (x, y, ...args) => {
      const time = document.timeline.currentTime
      if (frames.at(-1)?.time !== time) frames.push({ time, dots: [] })
      frames.at(-1).dots.push({ x, y })
      arc.call(ctx, x, y, ...args)
    }
    try {
      let now
      do { now = await new Promise(requestAnimationFrame) } while (now - start < duration)
    } finally {
      ctx.arc = arc
    }
    // 前半段留给切档和变速过渡。扣除首尾循环，按每秒经过的轨道宽、高计算速度。
    const first = frames.find(frame => frame.time - start >= duration / 2)
    const last = frames.at(-1)
    if (!first || first === last) return []
    const seconds = (last.time - first.time) / 1000
    const { width, height } = canvas.getBoundingClientRect()
    return first.dots.map(({ x, y }, i) => {
      const dx = (x - last.dots[i].x) / width
      return { left: (dx - Math.round(dx)) / seconds, down: (last.dots[i].y - y) / height / seconds }
    })
  }, duration)
}

/** 工具区展开会把整张输入卡向上推。模型行跟随输入卡，底栏位置保持不动。 */
async function checkTools(page) {
  const tools = page.locator('[data-dsm-tools] > button').first()
  const picker = page.locator(mobileModel)
  const speed = picker.getByRole('switch', { name: 'Fast' })
  const model = picker.locator(modelButton)
  const review = page.locator('.review-composer-btn')
  const send = page.getByRole('button', { name: '发送消息', exact: true }).first()
  const input = page.locator('[data-input-scroll]').first()
  const { width } = page.viewportSize()
  let before
  for (const expanded of [false, true, false]) {
    if (before) await tools.tap()
    await page.locator('[data-dsm-terminal]').waitFor({ state: expanded ? 'visible' : 'hidden' })
    if (expanded) await page.getByText('工作目录', { exact: true }).first().waitFor()
    await speed.waitFor()
    assert.equal(await page.locator(modelButton).count(), 1)
    assert.equal(await page.getByRole('switch', { name: 'Fast' }).count(), 1)
    assert.match(await model.innerText(), /Test Model/)
    const [bolt, label, editor, box, submit] = await Promise.all([speed, model, input, review, send].map(el => el.boundingBox()))
    assert.ok([bolt, label, box, submit].every(rect => rect.x >= 0 && rect.x + rect.width <= width && rect.y >= 0))
    assert.ok(bolt.x + bolt.width <= label.x && Math.abs(bolt.y - label.y) < 5 && label.y + label.height <= editor.y)
    if (!before) {
      const icon = await speed.locator('svg').boundingBox()
      const name = await textBounds(model.locator('[data-model-id]'))
      const gap = name.left - (icon.x + icon.width)
      assert.ok(gap >= 0 && gap <= 7, JSON.stringify({ gap, icon, name }))
      // 两个可见控件的相邻边缘也应分别命中各自的按钮。
      for (const [control, inset] of [[speed, -2], [model, 2]]) {
        assert.ok(await control.evaluate((button, dx) => {
          const rect = button.getBoundingClientRect()
          return button.contains(document.elementFromPoint((dx < 0 ? rect.right : rect.left) + dx, rect.y + rect.height / 2))
        }, inset))
      }
    }
    assert.ok(Math.abs(box.y - submit.y) < 5)
    before ??= box
    assert.ok(Math.abs(box.x - before.x) < 1 && Math.abs(box.y - before.y) < 1, JSON.stringify({ before, box }))
  }
}

/** 只计入实际显示的文字，保留在读屏名称和悬浮提示中的长读数不占布局。 */
function statReadings(dock) {
  return dock.evaluate(node => [...node.querySelectorAll('button, [data-composer-stat] > span')].filter(b => b.offsetWidth).map(button => {
    const icon = button.querySelector('svg').getBoundingClientRect()
    const after = getComputedStyle(button, '::after').content
    const style = getComputedStyle(button)
    return { text: button.innerText + (after === 'none' ? '' : JSON.parse(after)),
      left: icon.left, right: button.getBoundingClientRect().right - parseFloat(style.paddingRight), gap: parseFloat(style.columnGap),
      icon: icon.width, center: icon.y + icon.height / 2, clipped: button.scrollWidth > button.clientWidth }
  }))
}

test('会话统计在手机上常驻并精简，展开工具不变，宽屏恢复完整读数', { timeout: 100000 }, async t => {
  const record = (type, fields) => JSON.stringify({ type, payload: { turn_id: 't1', ...fields } }) + '\n'
  const call = (i, input_tokens, cached_input_tokens) => record('token_usage_record', {
    response_id: String(i), model: 'gpt-6.3-astra', usage: { input_tokens, cached_input_tokens, output_tokens: 1000 },
  })
  const web = await start(t, record('event_msg', { type: 'task_started' }), '测试滚动时信息栏能否遮住正文。'.repeat(80))
  const page = await skin(web, true, 2.56)
  const dock = page.locator('[data-composer-dock]')
  const tools = page.locator('[data-dsm-tools] > button').first()
  assert.equal(await dock.isVisible(), false)
  // 先收到仅含输出的记录，没有缓存分母。补齐用量后应原地更新。
  await appendFile(web.rollout, call(0, 0, 0))
  await dock.getByText(/1K tok/).waitFor({ state: 'attached' })
  assert.deepEqual((await statReadings(dock)).map(r => r.text), ['1 轮 · 1 次', '1K'])
  await appendFile(web.rollout, Array.from({ length: 69 }, (_, i) => call(i + 1, 131000, 119210)).join('')
    + record('event_msg', { type: 'token_count', info: { last_token_usage: { total_tokens: 25000 }, model_context_window: 100000 } })
    + record('event_msg', { type: 'task_complete', duration_ms: 700000 }))
  await dock.getByText('25%', { exact: true }).waitFor({ state: 'attached' })
  assert.ok(await dock.isVisible(), '收起工具时仍应显示统计')
  await page.locator('[data-conversation-scroll]').evaluate(node => { node.scrollTop = node.scrollHeight / 3 })
  const colors = new Set()
  for (const width of [360, 320, 422, 430]) {
    await page.setViewportSize({ width, height: 745 })
    if (width === 320 || width === 422) await tools.tap()
    if (width === 430) {
      await page.emulateMedia({ colorScheme: 'dark' })
      await page.locator('body[data-ds-dark-theme]').waitFor()
    }
    const card = await page.locator('[data-composer-card]').boundingBox()
    const row = await dock.boundingBox()
    assert.ok(row.y + row.height <= card.y && row.x >= 0 && row.x + row.width <= width)
    const readings = await statReadings(dock)
    if (process.env.SCREENSHOTS) await page.screenshot({ path: '.runtime/stats-' + width + '.png',
      clip: { x: 0, y: row.y - 64, width, height: row.height + 120 } })
    const color = await dock.evaluate(node => getComputedStyle(node).backgroundColor)
    assert.match(color, /^rgb\(/)
    colors.add(color)
    assert.deepEqual(readings.map(r => r.text), ['1 轮 · 70 次', '9.1M · 91%', '25%'])
    assert.ok(readings.every(r => r.icon > 0 && r.gap === 6 && !r.clipped))
    assert.ok(readings.every(r => Math.abs(r.center - (row.y + row.height / 2)) < 0.5), JSON.stringify({ row, readings }))
    // 比较可见内容的位置，避免整行留出了空间，图标和文字却仍旧挤在中间。
    const left = readings[0].left - card.x
    const right = card.x + card.width - readings.at(-1).right
    assert.ok(left < 17 && right < 17 && Math.abs(left - right) < 0.5, JSON.stringify({ width, left, right }))
  }
  assert.equal(colors.size, 2)
  await dock.locator('[data-composer-stat="usage"] button').tap()
  await page.locator('[data-session-stats-usage]').waitFor()
  await page.keyboard.press('Escape')
  await page.setViewportSize({ width: 768, height: 745 })
  await tools.waitFor({ state: 'detached' })
  assert.match(await dock.innerText(), /1 轮 · 70 次调用.*效率诊断.*9\.1M tok.*缓存命中 91%.*API \$/s)
  assert.deepEqual(web.errors, [])
})

test('Codex 模型行独立于输入工具，预测、终端及 Review 保留原交互', { timeout: 120000 }, async t => {
  const web = await start(t)
  const baseline = await skin(web, false)
  assert.equal(await baseline.locator(`${mobileModel}, [data-dsm-tools]`).count(), 0)
  await baseline.locator('[data-input-scroll] + div').getByRole('switch', { name: 'Fast' }).waitFor()
  const initial = await availableHeight(baseline)
  const page = await skin(web, true)
  await page.locator(mobileModel).waitFor()
  const compact = await availableHeight(page)
  t.diagnostic(`360 × 745 会话可见高度：${initial}px → ${compact}px`)
  assert.ok(compact > initial)
  await checkTools(page)
  const editor = page.locator('[data-composer-input]').first()
  await editor.click()
  await page.keyboard.press('Space')
  await page.waitForFunction(s => document.querySelector('[data-composer-input]').innerText === s, suggestion)
  await editor.press('Enter')
  await page.keyboard.insertText('补充一行')
  const draft = suggestion + '\n补充一行'
  assert.equal(await editor.innerText(), draft)
  // 最窄的测试视口也要容得下更长的「带草稿 Review」和发送按钮。
  await page.setViewportSize({ width: 320, height: 745 })
  await checkTools(page)
  await page.setViewportSize({ width: 768, height: 745 })
  await page.locator(mobileModel).waitFor({ state: 'detached' })
  await page.locator('[data-input-scroll] + div').getByRole('switch', { name: 'Fast' }).waitFor()
  await page.setViewportSize({ width: 430, height: 745 })
  await checkTools(page)
  await page.locator('.review-composer-btn').click()
  const modal = page.getByRole('dialog', { name: '独立 Review' })
  assert.equal(await modal.getByLabel('补充要求', { exact: true }).inputValue(), draft)
  assert.equal(await requestBack(page), true)
  await modal.waitFor({ state: 'hidden' })
  assert.equal(await editor.innerText(), draft)
  await page.locator('[data-dsm-header] button').last().click()
  await page.locator('header').getByText('Review', { exact: true }).first().waitFor()
  assert.deepEqual(web.errors, [])
})

test('选择器样式按设备保存，桌面沿用底栏，手机可切回原生入口', { timeout: 120000 }, async t => {
  const web = await start(t)
  const pc = await skin(web, false)
  await pc.setViewportSize({ width: 1280, height: 810 })
  const phone = await skin(web, true)
  const desktopPicker = pc.locator('[data-input-scroll] + div [data-chatgpt-picker="desktop"]')
  const mobilePicker = phone.locator(mobileModel)
  await mobilePicker.waitFor()
  assert.equal(await desktopPicker.count(), 0)

  async function settings(page) {
    if (page === phone) await page.locator('[data-sidebar-opener]:visible').first().tap()
    await page.getByRole('button', { name: '账号菜单' }).first().click()
    await page.getByText('设置', { exact: true }).last().click()
    const row = name => page.getByText(name, { exact: true }).locator('../..')
    await row('模型选择器样式').waitFor()
    assert.match(await row('模型选择器样式').innerText(), page === phone ? /仅影响移动端/ : /仅影响桌面端/)
    return async (name, choice) => {
      const button = row(name).getByRole('button')
      await button.scrollIntoViewIfNeeded()
      const select = page === phone ? 'tap' : 'click'
      await button[select]()
      await page.getByRole('menuitem', { name: choice, exact: true })[select]()
      await row(name).getByRole('button', { name: choice, exact: true }).waitFor()
    }
  }

  const draft = pc.locator('[data-composer-input]').first()
  await draft.click()
  await pc.keyboard.insertText('切换样式时保留')
  const desktop = await settings(pc)
  assert.equal(await pc.getByText('适用范围', { exact: true }).count(), 0)
  await desktop('模型选择器样式', 'ChatGPT 样式')
  await desktop('适用范围', '所有 Harness')
  await pc.keyboard.press('Escape')
  await desktopPicker.waitFor()
  assert.equal(await draft.innerText(), '切换样式时保留')
  const mobile = await settings(phone)
  await mobile('模型选择器样式', '默认')
  assert.equal(await requestBack(phone), true)
  await phone.getByText('模型选择器样式', { exact: true }).waitFor({ state: 'hidden' })
  await mobilePicker.waitFor({ state: 'detached' })
  await phone.locator('[data-input-scroll] + div').locator(modelButton).waitFor()
  assert.deepEqual(await web.api('codex/model-picker-style'), {
    desktop: { style: 'chatgpt', scope: 'all' }, mobile: { style: 'default', scope: 'codex' },
  })
  assert.equal(web.calls.some(call => call.method === 'thread/settings/update'), false)
  await pc.reload()
  const trigger = desktopPicker.getByRole('button', { name: /选择模型/ })
  const speed = desktopPicker.getByRole('switch', { name: 'Fast' })
  const tooltip = pc.getByRole('tooltip')
  const menu = pc.locator('[data-model-menu]')
  // 闪电和模型共用底色，但指针在两个热区之间移动时，提示和点击动作仍要分开。
  async function hover(control, hint) {
    await control.hover()
    await tooltip.filter({ hasText: hint }).waitFor()
    assert.equal(await tooltip.count(), 1)
    return desktopPicker.evaluate(group => ({
      background: getComputedStyle(group).backgroundColor,
      buttons: [...group.querySelectorAll('button')].map(button => getComputedStyle(button).backgroundColor),
    }))
  }
  const highlight = await hover(speed, /Fast/)
  assert.notEqual(highlight.background, 'rgba(0, 0, 0, 0)')
  assert.deepEqual(highlight.buttons, ['rgba(0, 0, 0, 0)', 'rgba(0, 0, 0, 0)'])
  assert.deepEqual(await hover(trigger, /Test Model/), highlight)
  await speed.click()
  await desktopPicker.locator('[role="switch"][aria-checked="true"]').waitFor()
  assert.equal(await menu.count(), 0)
  await trigger.click()
  await settle(menu)
  const anchor = await trigger.boundingBox()
  const panel = await menu.boundingBox()
  assert.ok(panel.y + panel.height <= anchor.y && Math.abs(panel.x + panel.width - anchor.x - anchor.width) < 1)
  const track = await menu.getByRole('slider').boundingBox()
  await pc.mouse.move(track.x + track.width * .18, track.y + track.height / 2)
  await pc.mouse.down()
  await pc.mouse.move(track.x + track.width - 4, track.y + track.height / 2, { steps: 12 })
  await pc.mouse.up()
  await desktopPicker.locator('[data-codex-effort="persistent"]').waitFor()
  assert.deepEqual(web.calls.filter(call => call.method === 'thread/settings/update').map(call => call.params), [
    { threadId: id, serviceTier: 'priority' },
    { threadId: id, model: 'gpt-test', effort: 'persistent' },
  ])
  assert.deepEqual(web.errors, [])
})

test('连续跨档复用标题，保存期间可以再次拖动，只追加最后松手的档位', { timeout: 120000 }, async t => {
  const web = await start(t)
  const page = await skin(web, true)
  const picker = page.locator(mobileModel)
  const menu = page.locator('[data-model-menu]')
  await picker.locator(modelButton).tap()
  const slider = menu.getByRole('slider')
  await slider.waitFor()
  await settle(menu)
  const { x, y, width, height } = await slider.boundingBox()
  const cdp = await page.context().newCDPSession(page)
  const touch = (type, fraction) => cdp.send('Input.dispatchTouchEvent', {
    type, touchPoints: fraction == null ? [] : [{ x: x + width * fraction, y: y + height / 2 }],
  })
  const sent = []
  const hold = Promise.withResolvers()
  const last = Promise.withResolvers()
  const received = Promise.withResolvers()
  t.after(() => { hold.resolve(); last.resolve() })
  await page.route('**/api/codex/thread-action', async route => {
    const action = route.request().postDataJSON()
    if (action.action === 'model') {
      sent.push(action.reasoningEffort)
      if (sent.length === 2) received.resolve()
      await (sent.length === 1 ? hold : last).promise
    }
    await route.continue()
  })
  const levels = await menu.locator('[data-codex-model-row]').evaluateHandle(row => {
    const events = { changed: 0, native: 0 }
    new MutationObserver(records => { events.changed += records.length })
      .observe(row, { subtree: true, childList: true, characterData: true })
    row.closest('[data-model-menu]').addEventListener('input', () => events.native++)
    return events
  })
  await touch('touchStart', .19)
  for (const [position, id] of [[.5, 'xhigh'], [.68, 'max'], [.5, 'xhigh']]) {
    await touch('touchMove', position)
    await menu.locator(`[data-codex-effort="${id}"]`).waitFor()
  }
  assert.deepEqual(sent, [])
  await touch('touchEnd')
  await menu.locator('[role="slider"][aria-busy="true"]').waitFor()
  assert.notEqual(await slider.getAttribute('aria-disabled'), 'true')
  assert.deepEqual(await levels.jsonValue(), { changed: 0, native: 0 })
  await touch('touchStart', .5)
  await touch('touchMove', .84)
  await menu.locator('[data-codex-effort="ultra"]').waitFor()
  await touch('touchEnd')
  // 再次选回最初的 medium 时，服务器尚未确认 xhigh，不能按旧值判定成无操作。
  await slider.press('Home')
  await slider.press('ArrowRight')
  await menu.locator('[data-codex-effort="medium"]').waitFor()
  hold.resolve()
  await received.promise
  assert.deepEqual(sent, ['xhigh', 'medium'])
  assert.equal(await slider.getAttribute('aria-valuetext'), 'medium')
  last.resolve()
  await menu.locator('[role="slider"][aria-busy="false"]').waitFor()
  assert.deepEqual(web.calls.filter(c => c.method === 'thread/settings/update').map(c => c.params.effort), sent)
  assert.equal(await picker.locator('[data-codex-effort]').getAttribute('data-codex-effort'), 'medium')
  // 最后一次失败后回到已确认的档位，键盘可以直接重试。
  await page.route('**/api/codex/thread-action', route => route.fulfill({ status: 400, json: { error: '模拟调档失败' } }), { times: 1 })
  await slider.press('End')
  await page.getByText(/模拟调档失败/).first().waitFor()
  assert.equal(await slider.getAttribute('aria-valuetext'), 'medium')
  await page.keyboard.press('ArrowRight')
  await picker.locator('[data-codex-effort="high"]').waitFor()
  assert.equal(await slider.getAttribute('aria-valuetext'), 'high')
  assert.deepEqual(web.errors, [])
})

/** 切换子页后菜单会按新内容高度重新定位。等搜索框稳定可点，再检查可视范围。 */
async function findModel(menu, name) {
  await menu.locator('[data-codex-model-row]').tap()
  const input = menu.getByRole('searchbox')
  await input.tap()
  const panel = await menu.boundingBox()
  assert.ok(panel.y >= 0 && panel.y + panel.height <= menu.page().viewportSize().height, JSON.stringify(panel))
  assert.equal(await input.inputValue(), '')
  await input.fill(name)
  return menu.getByRole('menuitemradio')
}

test('切换模型立即回到原卡片，失败回退，卡外关闭后迟到的回执不再打开卡片', { timeout: 120000 }, async t => {
  const web = await start(t)
  const page = await skin(web, true)
  const model = page.locator(mobileModel).locator(modelButton).last()
  const menu = page.locator('[data-model-menu]')
  const row = menu.locator('[data-codex-model-row]')
  const slider = menu.getByRole('slider')
  await model.tap()
  const card = await menu.elementHandle()
  const writes = () => web.calls.filter(row => row.method === 'thread/settings/update').map(row => row.params)
  const action = '**/api/codex/thread-action'

  for (const fail of [true, false]) {
    const hold = Promise.withResolvers()
    await page.route(action, async route => {
      await hold.promise
      if (fail) await route.fulfill({ status: 400, json: { error: '模拟切换模型失败' } })
      else await route.continue()
    }, { times: 1 })
    const option = await findModel(menu, 'Top max')
    const [request] = await Promise.all([page.waitForRequest(action), option.tap()])
    try {
      // 保持请求挂起，证明目标档位与可用范围不依赖回执。
      await row.filter({ hasText: 'Top max' }).waitFor()
      assert.equal(await slider.getAttribute('aria-valuetext'), 'high')
      assert.equal(await slider.getAttribute('aria-valuemax'), '1')
      assert.ok(await card.evaluate(node => node.isConnected && !node.inert))
      assert.deepEqual(writes(), [])
      if (!fail) {
        await page.touchscreen.tap(4, 4)
        await menu.waitFor({ state: 'detached' })
      }
    } finally {
      hold.resolve()
    }
    assert.equal((await request.response()).status(), fail ? 400 : 200)
    if (fail) {
      await page.getByText(/模拟切换模型失败/).first().waitFor()
      await row.filter({ hasText: 'Test Model' }).waitFor()
      assert.equal(await slider.getAttribute('aria-valuetext'), 'medium')
      assert.ok(await card.evaluate(node => node.isConnected && !node.inert))
    }
  }
  await model.getByText('Top max', { exact: true }).waitFor()
  await settle(model)
  assert.equal(await menu.count(), 0)
  assert.deepEqual(writes(), [{ threadId: id, model: 'top-max', effort: 'high' }])
  assert.deepEqual(web.errors, [])
})

test('手机模型栏可直接切速、拖动和重置强度、搜索切换模型', { timeout: 120000 }, async t => {
  const web = await start(t)
  const page = await skin(web, true)
  await page.setViewportSize({ width: 360, height: 456 })
  const picker = page.locator(mobileModel)
  const model = picker.locator(modelButton).last()
  const fastSwitch = picker.getByRole('switch', { name: 'Fast' })
  const menu = page.locator('[data-model-menu]')
  const slider = menu.getByRole('slider')
  const modelRow = menu.getByRole('menuitem', { name: /模型/ })
  const reset = menu.locator('[data-codex-effort-reset]')
  const writes = () => web.calls.filter(row => row.method === 'thread/settings/update').map(row => row.params)
  const expected = []
  // 同时核对浏览器提交数和 Codex 写入。重复请求可能被 Host 去重。
  let submissions = 0
  page.on('request', request => {
    if (request.url().endsWith('/api/codex/thread-action') && request.postDataJSON().action === 'model') submissions++
  })
  async function choose(action, changes) {
    const [response] = await Promise.all([page.waitForResponse('**/api/codex/thread-action'), action()])
    assert.equal(response.status(), 200, await response.text())
    expected.push({ threadId: id, ...changes })
    assert.equal(submissions, expected.length)
    assert.deepEqual(writes(), expected)
  }
  async function adjust(action, changes) {
    const card = await menu.elementHandle()
    await choose(action, changes)
    assert.ok(await card.evaluate(node => node.isConnected && !node.inert), '调整时原卡片应保持可操作')
    assert.equal(await model.getAttribute('aria-expanded'), 'true')
  }
  // 在点击之前监听真实动画，短动画不依赖自动化拿到页面控制权的时机。
  const phases = await page.evaluateHandle(() => {
    const seen = new Set()
    document.addEventListener('animationstart', ({ target, pseudoElement }) => {
      const panel = target.closest('[data-model-menu]')
      if (!panel || !parseFloat(getComputedStyle(target, pseudoElement || null).animationDuration)) return
      seen.add(panel.dataset.menuPhase)
      if (panel.dataset.menuPhase === 'dismiss' && !panel.inert) seen.add('interactive-exit')
    })
    return seen
  })
  async function checkLevel(id) {
    const level = '[data-codex-effort="' + id + '"]'
    const title = menu.locator(level)
    const caption = picker.locator(level)
    await Promise.all([title.waitFor(), caption.waitFor()])
    await Promise.all([settle(menu), settle(picker)])
    const panel = await menu.boundingBox()
    for (const label of [title, modelRow.locator('[data-model-id]')]) {
      const text = await textBounds(label)
      const dx = text.x + text.width / 2 - (panel.x + panel.width / 2)
      assert.ok(text.width > 0 && Math.abs(dx) <= 1, JSON.stringify({ id, dx, panel, text }))
    }
    return Promise.all([title, caption].map(label => label.evaluate(node => getComputedStyle(node).color)))
  }
  await choose(() => fastSwitch.tap(), { serviceTier: 'priority' })
  await picker.locator('[role="switch"][aria-checked="true"]').waitFor()
  await model.tap()
  // 连续切换卡片里的 Fast，再直接操作滑杆，不借助输入栏重新打开卡片。
  const cardSwitch = menu.getByRole('switch', { name: 'Fast' })
  const flowing = async () => (await particleMotion(menu, 180)).some(dot => dot.left || dot.down)
  async function particleSpeed() {
    const dots = await particleMotion(menu)
    assert.ok(dots.length > 1 && dots.every(dot => dot.left > 0 && Math.abs(dot.down) < .01), '每颗星点都应水平左移')
    return dots.reduce((sum, dot) => sum + dot.left, 0) / dots.length
  }
  for (const enabled of [false, true]) {
    await adjust(() => cardSwitch.tap(), { serviceTier: enabled ? 'priority' : 'default' })
    await picker.locator(`[role="switch"][aria-checked="${enabled}"]`).waitFor()
    assert.equal(await cardSwitch.getAttribute('aria-checked'), String(enabled))
    assert.equal(await flowing(), enabled, '普通档位的轨道动效应跟随 Fast')
  }
  assert.equal(await slider.getAttribute('aria-valuetext'), 'medium')
  const track = await slider.boundingBox()
  await adjust(() => slider.tap({ position: { x: 5, y: track.height / 2 } }), { model: 'gpt-test', effort: 'low' })
  await checkLevel('low')
  // 单独等一次完整退出。快速重开时浏览器可能在首次绘制前合并两次状态切换。
  await model.tap()
  await menu.waitFor({ state: 'detached' })
  assert.deepEqual(await phases.evaluate(seen => [...seen].sort()), ['dismiss', 'enter'])
  await model.tap()
  await checkLevel('low')
  // 连续触摸关闭再打开。新一轮入场结束后，旧的退出定时器不能把可交互的面板卸载。
  const trigger = await model.boundingBox()
  for (let i = 0; i < 2; i++) await page.touchscreen.tap(trigger.x + trigger.width / 2, trigger.y + trigger.height / 2)
  await settle(menu)
  assert.equal(await slider.getAttribute('aria-valuetext'), 'low')

  // 用真实触屏序列跨越多个档位，同时装载侧栏手势插件，手指松开前不应写任何设置。
  const cdp = await page.context().newCDPSession(page)
  const { x, y, width, height } = await slider.boundingBox()
  const thumb = menu.locator('[data-codex-effort-thumb]')
  const origin = await thumb.boundingBox()
  const touch = (type, fraction) => cdp.send('Input.dispatchTouchEvent', {
    type, touchPoints: fraction == null ? [] : [{ x: x + width * fraction, y: y + height / 2 }],
  })
  for (const cancel of [true, false]) {
    await touch('touchStart', (origin.x + origin.width / 2 - x) / width)
    await touch('touchMove', 0.25)
    // 三个触点都对应 xhigh。在浏览器绘制下一帧后取样，不等过渡结束，以免漏掉滞后和跳档。
    for (const fraction of [0.46, 0.5, 0.54]) {
      await touch('touchMove', fraction)
      const finger = x + width * fraction
      const { marker, fill } = await menu.evaluate(async panel => {
        await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)))
        const knob = panel.querySelector('[data-codex-effort-thumb]').getBoundingClientRect()
        const rail = panel.querySelector('[data-codex-effort-fill]').getBoundingClientRect()
        return { marker: knob.x + knob.width / 2, fill: rail.right }
      })
      assert.ok(Math.abs(marker - finger) < 3 && Math.abs(fill - marker) < 2, JSON.stringify({ finger, marker, fill }))
      assert.equal(await slider.getAttribute('aria-valuetext'), 'xhigh')
      assert.match(await menu.innerText(), /xhigh/i)
    }
    assert.equal(await picker.locator('[data-codex-effort]').getAttribute('data-codex-effort'), 'low')
    assert.equal(submissions, expected.length)
    if (cancel) {
      await touch('touchCancel')
      assert.equal(await slider.getAttribute('aria-valuetext'), 'low')
      await settle(menu)
      assert.doesNotMatch(await menu.innerText(), /xhigh/i)
      assert.ok(Math.abs((await thumb.boundingBox()).x - origin.x) < 1)
    } else {
      await adjust(() => touch('touchEnd'), { model: 'gpt-test', effort: 'xhigh' })
    }
  }
  assert.equal(await page.locator('[data-shortcut-modal="sidebar"]:visible').count(), 0)
  const fastXHigh = await checkLevel('xhigh')
  const snapped = await thumb.boundingBox()
  assert.ok(Math.abs(snapped.x + snapped.width / 2 - (x + width / 2)) < 1, '松手后应吸附到最近档位')
  // 关掉 Fast 后单独检查档位动效，避免把速度产生的流星当成强度高亮。
  await adjust(() => cardSwitch.tap(), { serviceTier: 'default' })
  await adjust(() => slider.press('ArrowLeft'), { model: 'gpt-test', effort: 'high' })
  const [ordinary, caption] = await checkLevel('high')
  assert.deepEqual(fastXHigh, [ordinary, caption], 'Fast 不应改变未封顶 xhigh 的配色')
  assert.equal(await flowing(), false)
  const bursts = await page.evaluateHandle(() => {
    const starts = []
    document.addEventListener('animationstart', ({ target, pseudoElement }) => {
      if (!target.closest('[data-codex-effort-thumb]')) return
      const style = getComputedStyle(target, pseudoElement || null)
      if (pseudoElement && style.animationIterationCount === '1' && parseFloat(style.animationDuration)) starts.push(pseudoElement)
    })
    return starts
  })
  async function checkEffects(effort, highlighted) {
    const [title, label] = await checkLevel(effort)
    assert.equal(await slider.getAttribute('aria-valuetext'), effort)
    assert.equal(await flowing(), highlighted, `${effort} 流动轨道`)
    const gradient = await menu.locator('[data-codex-effort-fill]').evaluate(fill => {
      const layer = getComputedStyle(fill.firstElementChild, '::before')
      return Number(layer.opacity) > 0 ? layer.backgroundImage : 'none'
    })
    const emitted = await bursts.evaluate(starts => starts.splice(0))
    if (!highlighted) {
      assert.deepEqual([title, label], [ordinary, caption])
      assert.equal(gradient, 'none')
      assert.deepEqual(emitted, [])
      return
    }
    assert.match(gradient, /linear-gradient/)
    assert.equal(label, title)
    assert.ok(emitted.length > 0 && new Set(emitted).size === emitted.length, `切入 ${effort} 时每层光点应只扩散一次`)
    return { title, gradient }
  }
  for (const effort of ['xhigh', 'max']) {
    await adjust(() => slider.press('ArrowRight'), { model: 'gpt-test', effort })
    await checkEffects(effort, false)
  }
  await adjust(() => slider.tap({ position: { x: width * 0.8, y: height / 2 } }), { model: 'gpt-test', effort: 'ultra' })
  const enhanced = await checkEffects('ultra', true)
  const normal = await particleSpeed()
  assert.ok(normal > .13 && normal < .17, `普通速度下星点应向左漂移，实测每秒 ${normal} 个轨道宽`)
  await adjust(() => slider.press('ArrowRight'), { model: 'gpt-test', effort: 'persistent' })
  await checkLevel('persistent')
  const orbit = (await particleMotion(menu)).filter(point => Math.abs(point.down) > .05)
  assert.ok(orbit.some(point => point.left > .05) && orbit.some(point => point.left < -.05),
    'Persistent 星点应同时上下移动并沿轨道双向穿行')
  await adjust(() => slider.press('ArrowLeft'), { model: 'gpt-test', effort: 'ultra' })
  assert.deepEqual(await checkEffects('ultra', true), enhanced)
  await adjust(() => cardSwitch.tap(), { serviceTier: 'priority' })
  await picker.locator('[role="switch"][aria-checked="true"]').waitFor()
  const accelerated = await particleSpeed()
  assert.ok(accelerated > normal * 3, `Fast 星点应明显加速，实测每秒 ${accelerated} 个轨道宽`)
  assert.deepEqual(await phases.evaluate(seen => [...seen].sort()), ['dismiss', 'enter'])
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await phases.evaluate(seen => seen.clear())
  await adjust(() => slider.press('ArrowRight'), { model: 'gpt-test', effort: 'persistent' })
  const [persistent, persistentCaption] = await checkLevel('persistent')
  assert.equal(await flowing(), false)
  assert.equal(await slider.evaluate(node => node.getAnimations({ subtree: true }).length), 0)
  assert.equal(persistent, persistentCaption)
  assert.equal(new Set([ordinary, caption, enhanced.title, persistent]).size, 4)
  await adjust(() => reset.tap(), { model: 'gpt-test', effort: 'medium' })
  await checkLevel('medium')
  assert.equal(await requestBack(page), true)
  await menu.waitFor({ state: 'hidden' })
  assert.deepEqual(await phases.evaluate(seen => [...seen]), [])
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  assert.equal(await fastSwitch.getAttribute('aria-checked'), 'true')
  assert.match(await model.innerText(), /medium/i)

  async function search(name, changes) {
    const original = await menu.elementHandle()
    const option = await findModel(menu, name)
    if (changes) await choose(() => option.tap(), changes)
    else await option.tap()
    await model.filter({ hasText: name }).waitFor()
    await modelRow.filter({ hasText: name }).waitFor()
    assert.ok(await original.evaluate(node => node.isConnected && !node.inert), '选择模型后应保留原卡片')
    assert.equal(await model.getAttribute('aria-expanded'), 'true')
    assert.equal(submissions, expected.length)
  }
  await model.tap()
  await search('Fixed', { model: 'fixed', effort: 'high', serviceTier: 'default' })
  assert.equal(await fastSwitch.count(), 0)
  await search('Fixed')
  await menu.getByText('high', { exact: true }).waitFor()
  assert.equal(await slider.count(), 0)
  // 同一档位在另一个模型上封顶时，标题、常驻栏和轨道应与 Ultra 一致。
  for (const effort of ['xhigh', 'max']) {
    const target = 'top-' + effort
    await search('Top ' + effort, { model: target, effort: 'high' })
    await checkLevel('high')
    await adjust(() => slider.press('End'), { model: target, effort })
    assert.deepEqual(await checkEffects(effort, true), enhanced)
  }
  await search('Plain', { model: 'plain' })
  assert.equal(await slider.count() + await reset.count(), 0)
  assert.doesNotMatch(await model.innerText(), /high|max/i)
  await search('Multi', { model: 'multi' })
  await model.tap()
  await menu.waitFor({ state: 'hidden' })
  await picker.locator(modelButton).first().tap()
  await choose(() => page.getByText('Ultra Fast', { exact: true }).tap(), { serviceTier: 'ultrafast' })
  await picker.getByText('Ultra Fast', { exact: true }).waitFor()
  await model.tap()
  for (const [name, serviceTier] of [['Fast', 'priority'], ['Ultra Fast', 'ultrafast']]) {
    await menu.locator('button[aria-haspopup="menu"]').tap()
    const speed = menu.getByRole('menuitem', { name, exact: true })
    await adjust(() => speed.tap(), { serviceTier })
    await picker.locator(`[data-codex-speed="${serviceTier}"]`).waitFor()
    await speed.waitFor({ state: 'hidden' })
  }
  await page.touchscreen.tap(4, 4)
  await menu.waitFor({ state: 'hidden' })
  await page.setViewportSize({ width: 320, height: 300 })
  await model.tap()
  await search('Long', { model: 'long', serviceTier: 'default' })
  const label = await model.boundingBox()
  assert.ok(label.x >= 0 && label.x + label.width <= 320)
  assert.equal(web.calls.some(row => ['turn/start', 'thread/queue/add'].includes(row.method)), false)
  assert.deepEqual(web.errors, [])
})

test('审批占用输入区时仍可操作', { timeout: 100000 }, async t => {
  const web = await start(t)
  const { api, cwd, context, url } = web
  await api('acp/sessions?agentId=fixture&cwd=' + encodeURIComponent(cwd))
  await api('codex/web-mode', { defaultMode: 'acp:fixture' })
  await api('codex/web-mode', { coexist: false })
  const browser = await context.browser().newContext({
    viewport: { width: 390, height: 745 }, locale: 'zh-CN', hasTouch: true, isMobile: true,
    userAgent: 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/131.0.0.0 Mobile Safari/537.36',
    storageState: await context.storageState(),
  })
  const page = await browser.newPage()
  page.setDefaultTimeout(10000)
  await page.addInitScript(() => localStorage.setItem('dsh.acp:fixture.sessions.current', JSON.stringify({ sessionId: 'fixture:existing' })))
  await page.goto(new URL('/?mode=aggregate', url).href)
  const next = page.getByRole('button', { name: /^(Continue|继续)$/ })
  if (await next.count()) await next.click()
  const editor = page.locator('[data-conversation-session="fixture:existing"] [data-composer-input]').first()
  await page.locator('[data-dsm-tools]').first().waitFor()
  await editor.click()
  await page.keyboard.insertText('approval')
  await page.getByRole('button', { name: '发送消息', exact: true }).first().click()
  await page.getByRole('button', { name: 'Allow', exact: true }).first().waitFor()
  await page.getByRole('button', { name: 'Reject', exact: true }).first().click()
  await page.getByText('reject-native', { exact: true }).first().waitFor()
  await editor.waitFor()
  assert.deepEqual(web.errors, [])
})
