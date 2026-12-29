/** 复现 WebView 的同步返回请求。true 表示客户端应留在当前页面。 */
export function requestBack(page) {
  return page.evaluate(() => !window.dispatchEvent(new Event('dsh:back', { cancelable: true })))
}
