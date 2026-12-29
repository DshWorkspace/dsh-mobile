// DSH 把 Lexical 编入输入栏，外部包导入的命令对象与当前编辑器不共享身份。
// 沿用 DSH 在 KEY_BACKSPACE 上使用的 COMMAND_PRIORITY_BEFORE_CRITICAL。
const COMMAND_PRIORITY_BEFORE_CRITICAL = -4

/** 仅接管主输入框的普通回车。软键盘直接送来的 insertParagraph 仍由 Lexical 处理。 */
export function installMobileEnter(input) {
  const { editor } = input
  const commands = Array.from(editor._commands?.keys() ?? [])
  const enter = commands.find(key => key.type === 'KEY_ENTER_COMMAND')
  const lineBreak = commands.find(key => key.type === 'INSERT_LINE_BREAK_COMMAND')
  if (!enter || !lineBreak) return

  return editor.registerCommand(enter, event => {
    if (event && (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.getModifierState('AltGraph'))) return false
    const root = editor.getRootElement()
    if (!root?.closest('[data-conversation-variant="main"]')) return false
    // 选词回车应由输入法消费，不取消浏览器默认操作，也不继续送到发送命令。
    if (event?.isComposing || event?.keyCode === 229 || editor.isComposing() || root.hasAttribute('data-composer-composing')) return true
    event?.preventDefault()
    if (!event?.repeat && root.isContentEditable && input.arbitrate('enter', false) === 'pass') {
      editor.dispatchCommand(lineBreak, false)
    }
    return true
  }, COMMAND_PRIORITY_BEFORE_CRITICAL)
}
