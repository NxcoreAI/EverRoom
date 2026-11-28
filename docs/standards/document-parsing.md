# 文档解析：选用的库和格式覆盖

改 `apps/gateway/src/modules/document-understanding/` 或 `submodules/everroom-connectors/gateway-module/converters.ts` 以前先看这里。新增依赖按“标准库 → 已装依赖 → 框架自带 → 新增依赖”的顺序选，选了新增的登记到本表。

## 一句话

每种常见格式在进程里按结构读，不调外部命令、不联网（旧版 Office 例外：本机要装 LibreOffice）。扫描页和图片用随包的苹果 Vision 识图（`apps/desktop/build/vision-ocr/`）。

## 库

| 能力 | 用的库 | 用在哪 |
|---|---|---|
| PDF 文字层、页面渲染 | `pdfjs-dist` | `pdf.ts`：逐行取字和位置、按空当恢复表格、渲染整页 |
| 生成 PDF（只在测试里） | `pdf-lib` | `tests/document-understanding-readers.test.ts` |
| docx/xlsx/pptx 的 zip 与 XML | `jszip` + 自己的命名空间无关解析 | `readers/ooxml.ts`、`docx.ts`、`xlsx.ts`、`pptx.ts` |
| xlsx 的格式取数（百分号、日期、公式结果） | `exceljs` | `readers/xlsx.ts` |
| HTML | `happy-dom` | `readers/html.ts` |
| eml | `mailparser` | `readers/eml.ts` |
| Outlook msg | `@kenjiuno/msgreader`，解压富文本用 `@kenjiuno/decompressrtf` | `readers/msg.ts` |
| RTF 取字 | 自己写（`readers/rtf.ts`） | msg 里只有富文本的正文；LibreOffice 读不了 Outlook 那种带网页标记的 RTF |
| 旧版 doc/xls/ppt/odt | 本机 LibreOffice（`soffice`）转成新格式 | `converters.ts` |
| OCR | 随包的 `vision-ocr`（苹果 Vision） | `infrastructure/local-ocr.ts` |
| 压缩包 | `jszip`（zip）；rar/7z 用系统 `tar` | `readers/archive.ts` |

## 不做的

1. 图里没有标数字的图表读不出精确值（柱高不等于数字）。
2. 手写内容不保证。
3. 旧版 Office 依赖用户电脑上的 LibreOffice，应用不随包带。
