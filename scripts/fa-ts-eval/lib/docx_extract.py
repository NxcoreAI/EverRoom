"""
docx 结构化提取：把 Word 文档解析成带章节路径的块序列。

设计目标：
- 保留块级顺序（段落 / 表格 / 列表项），每个块挂上它所属的章节路径
  （例如 ["四、投资方特殊权利", "4.2 反稀释权"]），供下游检查器按条款定位
- 表格保留为二维单元格矩阵，并记录列数是否一致
- 保留占位符（【 】）的原文，供占位符检查器统计
- 同时读 header / footer 文本与缓存域结果，供排版检查器使用
"""
from __future__ import annotations

import re
from dataclasses import dataclass, field
from pathlib import Path

from docx import Document
from docx.table import Table
from docx.text.paragraph import Paragraph


PLACEHOLDER_RE = re.compile(r"【[^】]*】")
# 章节编号：中文数字（一、二、）或阿拉伯（2.1 / 2.1.3），允许全角/半角点
SECTION_NUM_RE = re.compile(r"^\s*((?:[一二三四五六七八九十]+)[、.．]\s*|\d+(?:\.\d+)*\s+|\d+(?:\.\d+)*[、.．]\s*)")
HEADING_KEYWORDS = ("签署页", "附件", "附录")


@dataclass
class Block:
    index: int                     # 文档内全局块序号
    kind: str                      # paragraph | list_item | heading | table
    text: str                      # 段落文本（表格为单元格拼接）
    style: str                     # Word 样式名（Heading1 / ListParagraph / Normal ...）
    section_path: list[str] = field(default_factory=list)   # 所属章节链
    is_heading: bool = False
    heading_level: int = 0         # 1-based；0 表示非标题
    cells: list[list[str]] | None = None   # 表格：行 x 列
    table_col_counts: list[int] | None = None  # 表格每行列数（检查列数一致）
    placeholders: list[str] = field(default_factory=list)


@dataclass
class DocStructure:
    source: str
    blocks: list[Block]
    headings: list[Block]
    title: str
    header_text: str
    footer_text: str
    footer_has_page_field: bool
    footer_cached_result: str
    paragraph_count: int
    table_count: int
    char_count: int


def _is_list_paragraph(p: Paragraph) -> bool:
    style = (p.style.name or "") if p.style else ""
    if "List" in style or "列表" in style:
        return True
    # numbering 显式挂在段落上的情况
    pPr = p._p.pPr
    return bool(pPr is not None and pPr.numPr is not None)


def _heading_level(p: Paragraph) -> int:
    style = (p.style.name or "") if p.style else ""
    m = re.match(r"Heading\s*(\d)", style, flags=re.I)
    if m:
        return int(m.group(1))
    m = re.match(r"标题\s*(\d)", style)
    if m:
        return int(m.group(1))
    return 0


def _table_cells(tbl: Table) -> tuple[list[list[str]], list[int]]:
    rows: list[list[str]] = []
    col_counts: list[int] = []
    for row in tbl.rows:
        cells = [c.text.strip() for c in row.cells]
        rows.append(cells)
        col_counts.append(len(cells))
    return rows, col_counts


def _iter_block_items(doc: Document):
    """按文档真实顺序产出 Paragraph / Table（python-docx 的 paragraphs 与 tables 是分开的）。"""
    from docx.oxml.ns import qn

    body = doc.element.body
    para_by_el = {p._p: p for p in doc.paragraphs}
    tbl_by_el = {t._tbl: t for t in doc.tables}
    for child in body.iterchildren():
        if child.tag == qn("w:p"):
            p = para_by_el.get(child)
            if p is not None:
                yield p
        elif child.tag == qn("w:tbl"):
            t = tbl_by_el.get(child)
            if t is not None:
                yield t


def extract(path: str | Path) -> DocStructure:
    path = Path(path)
    doc = Document(str(path))

    blocks: list[Block] = []
    headings: list[Block] = []
    section_stack: list[tuple[int, str]] = []   # (level, title)
    idx = 0
    char_count = 0

    for item in _iter_block_items(doc):
        if isinstance(item, Table):
            cells, col_counts = _table_cells(item)
            text = "\n".join(" | ".join(r) for r in cells)
            placeholders = PLACEHOLDER_RE.findall(text)
            blocks.append(Block(
                index=idx, kind="table", text=text, style="Table",
                section_path=[s for _, s in section_stack],
                cells=cells, table_col_counts=col_counts, placeholders=placeholders,
            ))
            idx += 1
            continue

        p: Paragraph = item
        text = p.text.strip()
        if not text:
            continue
        style = (p.style.name or "Normal") if p.style else "Normal"
        lvl = _heading_level(p)
        is_list = _is_list_paragraph(p) and lvl == 0
        placeholders = PLACEHOLDER_RE.findall(text)
        char_count += len(text)

        if lvl > 0:
            # 章节标题：维护栈
            while section_stack and section_stack[-1][0] >= lvl:
                section_stack.pop()
            section_stack.append((lvl, text))
            b = Block(idx, "heading", text, style, [s for _, s in section_stack[:-1]],
                      is_heading=True, heading_level=lvl, placeholders=placeholders)
            headings.append(b)
        else:
            b = Block(idx, "list_item" if is_list else "paragraph", text, style,
                      [s for _, s in section_stack], placeholders=placeholders)
        blocks.append(b)
        idx += 1

    sec = doc.sections[0] if doc.sections else None
    header_text = "\n".join(p.text for p in sec.header.paragraphs) if sec else ""
    footer_paras = [p.text for p in sec.footer.paragraphs] if sec else []
    footer_text = "\n".join(footer_paras)
    footer_xml = sec.footer._element.xml if sec else ""
    footer_has_page_field = ("PAGE" in footer_xml and "fldChar" in footer_xml) or "instrText" in footer_xml
    footer_cached = ""
    m = re.search(r"第\s*(\d+)\s*页\s*/\s*共\s*(\d+)\s*页", footer_text)
    if m:
        footer_cached = m.group(0)

    title = headings[0].text if headings else (blocks[0].text if blocks else "")

    return DocStructure(
        source=str(path), blocks=blocks, headings=headings, title=title,
        header_text=header_text, footer_text=footer_text,
        footer_has_page_field=footer_has_page_field, footer_cached_result=footer_cached,
        paragraph_count=len(doc.paragraphs), table_count=len(doc.tables), char_count=char_count,
    )
