import { useLayoutEffect } from 'react'
import { Header } from './header.jsx'
import { Tools } from './tools.jsx'
import { installBack } from './back.js'
import { installFiles } from './files.js'
import header from './header.css'
import composer from './composer.css'

const id = '@lingsamuel/dsh-mobile'
const labels = {
  zh: { views: '切换视图', actions: '会话操作', tools: '输入工具', terminal: '终端', downloadFailed: '文件下载失败，请重试',
    turns: '{turns} 轮', calls: '{turns} 轮 · {calls} 次', steps: '{turns} 轮 · {steps} 步' },
  en: { views: 'Switch view', actions: 'Session actions', tools: 'Composer tools', terminal: 'Terminal', downloadFailed: 'Could not download the file. Try again.',
    turns: '{turns} turns', calls: '{turns} turns · {calls} calls', steps: '{turns} turns · {steps} steps' },
}

export const inject = ['slots', 'locale', 'uiResponsive']

const inspectorLauncher = '[data-slot="shell.overlay"] > [data-plugin="@deepseek-ai/dsh-experimental-inspector"] button[aria-haspopup="menu"]'

/** 诊断入口独立于会话。宽屏已打开的菜单通过 Portal 渲染，隐藏按钮时还需让原控件收起它。 */
function MobileOverlay() {
  useLayoutEffect(() => {
    document.querySelector(`${inspectorLauncher}[aria-expanded="true"]`)?.click()
  }, [])
  return <style>{`${inspectorLauncher} { display: none; }`}</style>
}

/** 只在目标设备的既有 Slot 内放开关。原组件继续负责输入状态、弹窗和命令。 */
export function apply(ctx) {
  ctx.effect(() => ctx.locale.register(id, labels))
  ctx.inject(['fileActions', 'contextMenus'], scope => {
    scope.effect(() => installFiles(scope, scope.locale.bind(id)))
  })
  ctx.effect(() => {
    const style = document.createElement('style')
    style.dataset.plugin = id
    style.textContent = header + composer
    document.head.append(style)
    return () => style.remove()
  })
  function mount(scope, name, Control, injectProps) {
    function Mobile({ useMobile, useMediaQuery, sessionId, t, input, useProjection }) {
      const mobile = useMobile()
      const narrow = useMediaQuery('(width < 768px)')
      return mobile && narrow ? <Control key={sessionId} t={t} input={input} useProjection={useProjection} /> : null
    }
    scope.slots.inject(name, () => scope.slots.register({ name, id, order: 100, locale: id, inject: injectProps }, Mobile))
  }
  mount(ctx, 'shell.overlay', MobileOverlay)
  mount(ctx, 'conversation.session.header.utilities', Header)
  ctx.inject(['sessions', 'conversation'], scope => {
    const inputFor = id => scope.conversation.input.for(scope.sessions.scope(id))
    scope.effect(() => installBack(inputFor))
    mount(scope, 'conversation.input.left', Tools, id => ({ input: inputFor(id) }))
  })
}
