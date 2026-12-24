interface Props {
  url: string
  name: string
  onExternal: () => void
}

// HTML 预览走独立文档的 iframe：sandbox 不带 allow-scripts / allow-same-origin，
// 页面脚本不能访问工作台，静态 HTML/CSS 仍可正常渲染；源码在“源码”视图里看。
export function HtmlPreview({ url, name, onExternal }: Props): JSX.Element {
  if (!url) {
    return (
      <div className="dev-file-empty">
        <span>没有可用的页面预览地址</span>
        <button type="button" onClick={onExternal}>用默认程序打开</button>
      </div>
    )
  }
  return (
    <div className="dev-html-viewer">
      <iframe
        className="dev-html-frame"
        src={url}
        title={`${name} 沙箱预览`}
        sandbox=""
        referrerPolicy="no-referrer"
      />
    </div>
  )
}
