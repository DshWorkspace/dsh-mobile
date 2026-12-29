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

/** 使用现有 Codex RPC 和 Orchestrator 离线夹具，完整装配 DSH 插件，避免读取个人会话。 */
async function start(t) {
  const cwd = resolve('.runtime')
  const now = Math.floor(Date.now() / 1000)
  const turn = { id: 't1', status: 'completed', items: [
    { type: 'userMessage', id: 'u', content: [{ type: 'text', text: '检查移动端排版' }] },
    { type: 'agentMessage', id: 'a', text: '移动端会话验证。' },
  ] }
  const thread = { id, cwd, projectId: 'proj', model: 'gpt-test', name: '移动端适配验证', preview: 'Layout',
    modelProvider: 'openai', source: 'cli', status: { type: 'idle' }, createdAt: now, updatedAt: now, turns: [turn] }
  const model = { id: thread.model, model: thread.model, displayName: 'Test Model', isDefault: true,
    defaultReasoningEffort: 'medium', supportedReasoningEfforts: [{ reasoningEffort: 'medium', description: 'default' }],
    serviceTiers: [{ id: 'fast', name: 'Fast', description: 'faster' }] }
  const { socketPath } = await nativeRpc(t, async (method, params) => {
    switch (method) {
      case 'project/list': return { data: [{ id: 'proj', name: 'Mobile Test', roots: [{ path: cwd }] }] }
      case 'thread/loaded/list': return { data: [id] }
      case 'thread/list': return { data: params.archived ? [] : [thread] }
      case 'thread/read':
      case 'thread/resume': return { thread, model: model.model, reasoningEffort: 'medium', modelProvider: 'openai', cwd }
      case 'thread/turns/list': return { data: [turn] }
      case 'modelProvider/list': return { data: [{ id: 'openai', name: 'OpenAI' }] }
      case 'model/list': return { data: [model] }
      case 'config/read': return { config: { model: model.model }, origins: {} }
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
  return web
}

async function skin(web, mobile) {
  const context = await web.context.browser().newContext({
    viewport: { width: 360, height: 745 }, hasTouch: true, isMobile: true, locale: 'zh-CN',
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
  await page.locator('[data-slot="conversation.input.model"] button[aria-haspopup="menu"]').last().waitFor()
  return page
}

function availableHeight(page) {
  return page.evaluate(() => document.querySelector('[data-composer-card]').getBoundingClientRect().top -
    document.querySelector('[data-conversation-scroll]').getBoundingClientRect().top)
}

test('Codex 输入预测、速度、终端及 Review 保留原交互', { timeout: 120000 }, async t => {
  const web = await start(t)
  const baseline = await skin(web, false)
  const initial = await availableHeight(baseline)
  const page = await skin(web, true)
  const compact = await availableHeight(page)
  t.diagnostic(`360 × 745 会话可见高度：${initial}px → ${compact}px`)
  assert.ok(compact > initial)
  const tools = page.locator('[data-dsm-tools] > button').first()
  const speed = page.getByRole('switch', { name: 'Fast' })
  const review = page.locator('.review-composer-btn')
  async function checkReviewPosition() {
    await speed.waitFor({ state: 'hidden' })
    const before = await review.boundingBox()
    await tools.click()
    await speed.waitFor()
    await page.locator('[data-dsm-terminal]').waitFor()
    await page.getByText('工作目录', { exact: true }).first().waitFor()
    const expanded = await review.boundingBox()
    await tools.click()
    await speed.waitFor({ state: 'hidden' })
    const collapsed = await review.boundingBox()
    for (const box of [expanded, collapsed]) {
      assert.ok(Math.abs(box.x - before.x) < 1 && Math.abs(box.y - before.y) < 1, JSON.stringify({ before, box }))
    }
  }
  await checkReviewPosition()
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
  await checkReviewPosition()
  const send = page.getByRole('button', { name: '发送消息', exact: true }).first()
  assert.ok(Math.abs((await review.boundingBox()).y - (await send.boundingBox()).y) < 5)
  await review.click()
  const modal = page.getByRole('dialog', { name: '独立 Review' })
  assert.equal(await modal.getByLabel('补充要求', { exact: true }).inputValue(), draft)
  await modal.getByRole('button', { name: '关闭' }).click()
  await page.locator('[data-dsm-header] button').last().click()
  await page.locator('header').getByText('Review', { exact: true }).first().waitFor()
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
