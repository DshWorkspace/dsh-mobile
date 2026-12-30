import { spawn, execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { resolve, join } from 'node:path'
import { createInterface } from 'node:readline'
import pkg from '../package.json' with { type: 'json' }

const bin = process.env.DSH_BIN || 'dsh'
const runtime = resolve('.runtime')

/** 源码目录用 link，依赖 Host 模块解析的插件用归档安装到 Profile。独立拷贝避免共享硬链接触发热重载。 */
export function installPlugins(home, profile, extras) {
  const archive = resolve('artifacts', pkg.name.slice(1).replace('/', '-') + '-' + pkg.version + '.tgz')
  const env = { ...process.env, DSH_HOME: home, TMPDIR: home, CI: '1' }
  for (const path of [archive, ...extras]) {
    const source = path.endsWith('.tgz') ? resolve(path) : 'link:' + resolve(path)
    execFileSync(bin, ['plugin', '--profile', profile, 'add', source,
      path === archive ? '--offline' : '--prefer-offline', '--package-import-method', 'copy',
      '--store-dir', join(runtime, 'pnpm-store')], { env, cwd: home, timeout: 60000 })
  }
}

/** 独立 Profile 只连接本地模拟模型，保留响应直到测试按停止。 */
export async function openHost(extra = []) {
  await mkdir(runtime, { recursive: true })
  process.env.TMPDIR = runtime
  const home = await mkdtemp(join(runtime, 'web-'))
  const model = createServer(request => request.resume())
  model.listen(0, '127.0.0.1')
  await once(model, 'listening')
  const env = { ...process.env, DSH_HOME: home, TMPDIR: home, CI: '1',
    DEEPSEEK_API_KEY: 'test', DEEPSEEK_BASE_URL: 'http://127.0.0.1:' + model.address().port,
    CODEX_HOME: join(home, 'codex'), DSH_CODEX_SOCKET: join(home, 'unused.sock') }
  const id = crypto.randomUUID()
  const now = new Date().toISOString()
  let host, exited
  const close = async () => {
    if (host && host.exitCode === null) host.kill()
    await exited
    model.closeAllConnections()
    model.close()
    await rm(home, { recursive: true, force: true })
  }
  try {
    await mkdir(join(home, 'storages'))
    await writeFile(join(home, 'storages', 'workspace.json'), JSON.stringify({
      unit: { name: 'workspace', version: 2 },
      global: { initialized: true, workspaceIds: [id], defaultWorkspaceId: id, archivedSessionIds: [], pinnedSessionIds: [] },
      tables: { workspaces: { [id]: { title: 'Mobile Test', path: home, sessionIds: [], createdAt: now, updatedAt: now } } },
    }))
    installPlugins(home, 'web', extra)
    host = spawn(bin, ['web', '--no-open', '--host', '127.0.0.1', '--port', '0'],
      { env, cwd: home, stdio: ['ignore', 'pipe', 'inherit'] })
    exited = once(host, 'close')
    for await (const line of createInterface({ input: host.stdout, signal: AbortSignal.timeout(30000) })) {
      if (line.startsWith('dsh web: ')) return { home, url: new URL(line.slice(9).trim()), close }
    }
    throw Error('测试服务启动失败')
  } catch (error) {
    await close()
    throw error
  }
}
