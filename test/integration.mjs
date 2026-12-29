import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { writeFile } from 'node:fs/promises'
import { resolve, join } from 'node:path'
import test from 'node:test'
import { nativeRpc } from '../../DSH_ChatGPT/test/support/codex-rpc.mjs'
import { openWeb } from '../../dsh-orchestrator/test/fixture.mjs'
import pkg from '../package.json' with { type: 'json' }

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
  { model: 'multi', displayName: 'Multi', serviceTiers: [fast, { id: 'ultrafast', name: 'Ultra Fast' }] },
  { model: 'long', displayName: 'Long Model Name for Compact Mobile Screens' },
]
const mobileModel = '[data-codex-mobile-model]'
const modelButton = '[data-slot="conversation.input.model"] button[aria-haspopup="menu"]'

/** 使用现有 Codex RPC 和 Orchestrator 离线夹具，完整装配 DSH 插件，避免读取个人会话。 */
async function start(t) {
  const cwd = resolve('.runtime')
  const now = Math.floor(Date.now() / 1000)
  const turn = { id: 't1', status: 'completed', items: [
    { type: 'userMessage', id: 'u', content: [{ type: 'text', text: '检查移动端排版' }] },
    { type: 'agentMessage', id: 'a', text: '移动端会话验证。' },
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
  process.env.REVIEW_CODEX_SOCKET = socketPath
  const web = await openWeb(true)
  t.after(() => web.close())
  const { home, agents } = web
  for (const spec of [resolve('artifacts', pkg.name + '-' + pkg.version + '.tgz'),
    'link:' + resolve('../dsh-global-terminal'), 'link:' + resolve('../dsh-mobile-gesture')]) {
    execFileSync(process.env.DSH_BIN || 'dsh', ['plugin', '--profile', 'review', 'add', spec,
      '--offline', '--store-dir', join(home, 'store')], { cwd: home, env: { ...process.env, DSH_HOME: home, TMPDIR: home } })
  }
  await writeFile(join(agents, 'web-predictions.json'), JSON.stringify({
    predictions: { [id]: { turnId: turn.id, text: suggestion, updatedAt: Date.now() } },
  }))
  return { ...web, calls }
}

async function skin(web, mobile) {
  const context = await web.context.browser().newContext({
    viewport: { width: 360, height: 745 }, hasTouch: mobile, isMobile: mobile, locale: 'zh-CN',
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
  await modal.getByRole('button', { name: '关闭' }).click()
  await page.locator('[data-dsm-header] button').last().click()
  await page.locator('header').getByText('Review', { exact: true }).first().waitFor()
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
    await menu.waitFor({ state: 'hidden' })
    expected.push({ threadId: id, ...changes })
    assert.equal(submissions, expected.length)
    assert.deepEqual(writes(), expected)
  }
  // 在点击之前监听真实动画，短动画不依赖自动化拿到页面控制权的时机。
  const phases = await page.evaluateHandle(() => {
    const seen = new Set()
    document.addEventListener('animationstart', ({ target }) => {
      const panel = target.closest('[data-model-menu]')
      if (!panel || !parseFloat(getComputedStyle(target).animationDuration)) return
      seen.add(panel.dataset.menuPhase)
      if (panel.dataset.menuPhase === 'dismiss' && !panel.inert) seen.add('interactive-exit')
    })
    return seen
  })
  async function openLevel(id) {
    await model.tap()
    const level = '[data-codex-effort="' + id + '"]'
    const title = menu.locator(level)
    const caption = picker.locator(level)
    await title.waitFor()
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
  await choose(() => menu.getByRole('switch', { name: 'Fast' }).tap(), { serviceTier: 'default' })
  await picker.locator('[role="switch"][aria-checked="false"]').waitFor()
  await choose(() => fastSwitch.tap(), { serviceTier: 'priority' })
  await model.tap()
  assert.equal(await slider.inputValue(), '1')
  const track = await slider.boundingBox()
  await choose(() => slider.tap({ position: { x: 5, y: track.height / 2 } }), { model: 'gpt-test', effort: 'low' })
  await openLevel('low')
  // 连续触摸关闭再打开。新一轮入场结束后，旧的退出定时器不能把可交互的面板卸载。
  const trigger = await model.boundingBox()
  for (let i = 0; i < 2; i++) await page.touchscreen.tap(trigger.x + trigger.width / 2, trigger.y + trigger.height / 2)
  await settle(menu)
  assert.equal(await slider.inputValue(), '0')

  // 用真实触屏序列跨越多个档位，同时装载侧栏手势插件，手指松开前不应写任何设置。
  const cdp = await page.context().newCDPSession(page)
  const { x, y, width, height } = await slider.boundingBox()
  const thumb = menu.locator('[data-codex-effort-thumb]')
  const startX = (await thumb.boundingBox()).x
  const touch = (type, fraction) => cdp.send('Input.dispatchTouchEvent', {
    type, touchPoints: fraction == null ? [] : [{ x: x + width * fraction, y: y + height / 2 }],
  })
  for (const cancel of [true, false]) {
    await touch('touchStart', 0.04)
    await touch('touchMove', 0.25)
    await touch('touchMove', 0.5)
    assert.equal(await slider.inputValue(), '3')
    assert.match(await menu.innerText(), /xhigh/i)
    await settle(menu)
    const marker = await thumb.boundingBox()
    assert.ok(Math.abs(marker.x + marker.width / 2 - (x + width / 2)) < 2)
    assert.ok((await menu.locator('[data-codex-effort-fill]').boundingBox()).width > width / 3)
    assert.equal(await picker.locator('[data-codex-effort]').getAttribute('data-codex-effort'), 'low')
    assert.equal(submissions, expected.length)
    if (cancel) {
      await touch('touchCancel')
      assert.equal(await slider.inputValue(), '0')
      assert.doesNotMatch(await menu.innerText(), /xhigh/i)
      await settle(menu)
      assert.ok(Math.abs((await thumb.boundingBox()).x - startX) < 1)
    } else {
      await choose(() => touch('touchEnd'), { model: 'gpt-test', effort: 'xhigh' })
    }
  }
  assert.equal(await page.locator('[data-shortcut-modal="sidebar"]:visible').count(), 0)
  const [ordinary, caption] = await openLevel('xhigh')
  await choose(() => slider.tap({ position: { x: width * 0.8, y: height / 2 } }), { model: 'gpt-test', effort: 'ultra' })
  const [ultra, ultraCaption] = await openLevel('ultra')
  assert.equal(ultra, ultraCaption)
  assert.deepEqual(await phases.evaluate(seen => [...seen].sort()), ['dismiss', 'enter'])
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await phases.evaluate(seen => seen.clear())
  await choose(() => slider.press('ArrowRight'), { model: 'gpt-test', effort: 'persistent' })
  const [persistent, persistentCaption] = await openLevel('persistent')
  assert.equal(persistent, persistentCaption)
  assert.equal(new Set([ordinary, caption, ultra, persistent]).size, 4)
  await choose(() => reset.tap(), { model: 'gpt-test', effort: 'medium' })
  assert.deepEqual(await phases.evaluate(seen => [...seen]), [])
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  assert.equal(await fastSwitch.getAttribute('aria-checked'), 'true')
  assert.match(await model.innerText(), /medium/i)

  async function search(name, changes) {
    await modelRow.tap()
    // 切换子页后菜单会按新内容高度重新定位。等搜索框稳定可点，再检查可视范围。
    const input = menu.getByRole('searchbox')
    await input.tap()
    const panel = await menu.boundingBox()
    assert.ok(panel.y >= 0 && panel.y + panel.height <= page.viewportSize().height, JSON.stringify(panel))
    await input.fill(name)
    const option = menu.getByRole('menuitemradio')
    await choose(() => option.tap(), changes)
    assert.ok((await model.innerText()).includes(name))
  }
  await model.tap()
  await search('Fixed', { model: 'fixed', effort: 'high', serviceTier: 'default' })
  assert.equal(await fastSwitch.count(), 0)
  await model.tap()
  await menu.getByText('high', { exact: true }).waitFor()
  assert.equal(await slider.count(), 0)
  await search('Plain', { model: 'plain' })
  await model.tap()
  await menu.waitFor()
  assert.equal(await slider.count() + await reset.count(), 0)
  assert.doesNotMatch(await model.innerText(), /high/i)
  await search('Multi', { model: 'multi' })
  await picker.locator(modelButton).first().tap()
  await choose(() => page.getByText('Ultra Fast', { exact: true }).tap(), { serviceTier: 'ultrafast' })
  await picker.getByText('Ultra Fast', { exact: true }).waitFor()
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
