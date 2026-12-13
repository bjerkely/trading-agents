"""Minimal escaping markdown -> HTML renderer (stdlib only).

Everything is HTML-escaped first, so target-authored text can never inject
markup. Supports: headings, bold/italic/code, fenced + inline code, tables,
lists, blockquotes, hr, safe links (http(s) || ./ relative only).
"""

from __future__ import annotations

import html
import re

_LINK_RE = re.compile(r"\[([^\]]+)\]\((https?://[^)\s]+|\.?/[^)\s]+)\)")

_SAFE_URL = re.compile(r"^(https?://|/?[\w.\-/#])")


def _inline(text: str) -> str:
    text = html.escape(text, quote=False)
    text = re.sub(r"\*\*\*(.+?)\*\*\*", r"<strong><em>\1</em></strong>", text)
    text = re.sub(r"\*\*(.+?)\*\*", r"<strong>\1</strong>", text)
    text = re.sub(r"(?<!\*)\*(?!\*)(.+?)(?<!\*)\*(?!\*)", r"<em>\1</em>", text)
    text = re.sub(r"`([^`]+)`", r"<code>\1</code>", text)
    text = _LINK_RE.sub(lambda m: (f'<a href="{m.group(2)}">{m.group(1)}</a>'
                                   if _SAFE_URL.match(m.group(2)) else m.group(1)), text)
    return text


def markdown_to_html(md: str) -> str:
    if not md:
        return ""
    lines = md.replace("\r\n", "\n").replace("\r", "\n").split("\n")
    out: list[str] = []
    para: list[str] = []
    list_items: list[str] | None = None
    ordered = False
    in_code = False
    code_lines: list[str] = []
    table_rows: list[str] = []
    i = 0

    def flush_para():
        nonlocal para
        if para:
            out.append("<p>" + "<br/>".join(_inline(l) for l in para) + "</p>")
            para = []

    def flush_list():
        nonlocal list_items, ordered
        if list_items:
            tag = "ol" if ordered else "ul"
            out.append(f"<{tag}>" + "".join(f"<li>{_inline(li)}</li>" for li in list_items)
                       + f"</{tag}>")
            list_items = None
            ordered = False

    def flush_table():
        nonlocal table_rows
        if table_rows:
            header = [c.strip() for c in table_rows[0].strip("|").split("|")]
            rows = [[c.strip() for c in r.strip("|").split("|")] for r in table_rows[1:]]
            rows = [r for r in rows if not all(re.fullmatch(r":?-{2,}:?", c or "---")
                                              for c in r)]
            th = "".join(f"<th>{_inline(c)}</th>" for c in header)
            trs = "".join("<tr>" + "".join(f"<td>{_inline(c)}</td>" for c in r) + "</tr>"
                          for r in rows if r)
            out.append(f"<table><thead><tr>{th}</tr></thead><tbody>{trs}</tbody></table>")
            table_rows = []

    while i < len(lines):
        line = lines[i]

        if line.strip().startswith("```"):
            flush_para(); flush_list(); flush_table()
            if in_code:
                out.append("<pre><code>" + html.escape("\n".join(code_lines), quote=False)
                           + "</code></pre>")
                code_lines = []
                in_code = False
            else:
                in_code = True
            i += 1
            continue

        if in_code:
            code_lines.append(line)
            i += 1
            continue

        stripped = line.strip()

        if stripped.startswith("|") and stripped.endswith("|") and "|" in stripped[1:-1]:
            flush_para(); flush_list()
            table_rows.append(stripped)
            i += 1
            continue
        else:
            flush_table()

        if not stripped:
            flush_para(); flush_list()
            i += 1
            continue

        m = re.match(r"^(#{1,6})\s+(.*)$", stripped)
        if m:
            flush_para(); flush_list()
            level = len(m.group(1))
            out.append(f"<h{level}>" + _inline(m.group(2)) + f"</h{level}>")
            i += 1
            continue

        if re.fullmatch(r"(-{3,}|\*{3,}|_{3,})", stripped):
            flush_para(); flush_list()
            out.append("<hr/>")
            i += 1
            continue

        if stripped.startswith("> "):
            flush_para(); flush_list()
            out.append("<blockquote>" + _inline(stripped[2:]) + "</blockquote>")
            i += 1
            continue

        m_ul = re.match(r"^[-*]\s+(.*)$", stripped)
        m_ol = re.match(r"^\d+[.)]\s+(.*)$", stripped)
        if m_ul or m_ol:
            flush_para()
            is_ol = bool(m_ol)
            if list_items is None or ordered != is_ol:
                flush_list()
                list_items, ordered = [], is_ol
            list_items.append((m_ul or m_ol).group(1))
            i += 1
            continue

        flush_list()
        para.append(line)
        i += 1

    flush_para(); flush_list(); flush_table()
    if in_code:
        out.append("<pre><code>" + html.escape("\n".join(code_lines), quote=False)
                   + "</code></pre>")
    return "\n".join(out)