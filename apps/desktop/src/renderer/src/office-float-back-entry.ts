/**
 * 资料页文件预览左上角那个悬浮返回按钮的壳。原生 Office 视图画在网页之上，
 * 网页里画的按钮会被它盖住，所以这个按钮单独住一个小窗：主进程按内容区的矩形
 * 把它摆在预览左上角，点它发一条消息回主窗口，主窗口里的预览据此收起。
 */
const ICON = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m12 19-7-7 7-7"/><path d="M19 12H5"/></svg>'

const root = document.getElementById('root')
if (root) {
  root.innerHTML = `<button type="button" title="返回" aria-label="返回">${ICON}</button>`
  const button = root.querySelector('button')
  // 点返回：先让按钮窗自己躲开，同一下再告诉主窗口收起预览（连点不会重复触发）。
  button?.addEventListener('click', () => {
    window.nxcore?.office?.closeFloatBack()
    window.nxcore?.office?.hideFloatBack()
  })
  button?.addEventListener('mouseenter', () => { button.classList.add('is-hover') })
  button?.addEventListener('mouseleave', () => { button.classList.remove('is-hover') })
}

const style = document.createElement('style')
style.textContent = `
  * { margin: 0; padding: 0; box-sizing: border-box; }
  html, body, #root { height: 100%; background: transparent; }
  body { overflow: hidden; user-select: none; cursor: default; -webkit-font-smoothing: antialiased; }
  button {
    display: grid;
    width: 32px;
    height: 32px;
    place-items: center;
    border: 1px solid #ececef;
    border-radius: 50%;
    background: #ffffff;
    color: #5c5c64;
    box-shadow: 0 1px 4px rgba(15, 23, 42, 0.12);
    cursor: pointer;
    transition: background 120ms ease, color 120ms ease;
  }
  button:hover, button.is-hover { background: #f6f6f7; color: #0a0a0b; }
  button:focus-visible { outline: 2px solid #7c6cf0; outline-offset: 2px; }
`
document.head.append(style)