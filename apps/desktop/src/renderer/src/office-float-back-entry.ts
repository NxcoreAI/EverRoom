/**
 * 资料页文件预览左上角悬浮按钮条的壳：返回 + 极简切换。原生 Office 视图画在
 * 网页之上，网页里画的按钮会被它盖住，所以按钮单独住一个小窗：主进程按内容区
 * 的矩形把它摆在预览左上角。返回发一条消息回主窗口收起预览；极简切换把当前
 * 预览实例编辑器的操作栏在「收起 / 展开」之间切一下。
 */
const BACK_ICON = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m12 19-7-7 7-7"/><path d="M19 12H5"/></svg>'
const CHROME_ICON = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 9h18"/></svg>'

const root = document.getElementById('root')
if (root) {
  root.innerHTML = `<div class="bar">
    <button type="button" id="back" title="返回" aria-label="返回">${BACK_ICON}</button>
    <button type="button" id="chrome" title="切换编辑器操作栏" aria-label="切换编辑器操作栏">${CHROME_ICON}</button>
  </div>`
  // 点返回：先让按钮窗自己躲开，同一下再告诉主窗口收起预览（连点不会重复触发）。
  root.querySelector('#back')?.addEventListener('click', () => {
    window.nxcore?.office?.closeFloatBack()
    window.nxcore?.office?.hideFloatBack()
  })
  // 极简切换：只发消息，不记状态（显隐的事实在编辑器渲染层）。
  root.querySelector('#chrome')?.addEventListener('click', () => {
    window.nxcore?.office?.floatBackToggleChrome()
  })
  for (const button of root.querySelectorAll('button')) {
    button.addEventListener('mouseenter', () => { button.classList.add('is-hover') })
    button.addEventListener('mouseleave', () => { button.classList.remove('is-hover') })
  }
}

const style = document.createElement('style')
style.textContent = `
  * { margin: 0; padding: 0; box-sizing: border-box; }
  html, body, #root { height: 100%; background: transparent; }
  body { overflow: hidden; user-select: none; cursor: default; -webkit-font-smoothing: antialiased; }
  .bar { display: flex; height: 100%; align-items: center; justify-content: center; gap: 6px; }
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
