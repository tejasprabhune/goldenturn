"""Read a Verbatim-style .docx into blocks: headings, tags and paragraphs of formatted runs.

Paragraph and character roles follow CardMirror's mapping (src/ooxml/styles.ts and
legacy-styles.ts): Heading 1 to 3 are pocket, hat and block; Heading 4 and the older "Tags"
styles are tags; StyleUnderline, Emphasis and Style13ptBold (and their legacy names) mark
underline, emphasis and cite runs. Each run carries its effective size in points, resolved from
the run, its character style, its paragraph style and the document defaults, so the unread text
of a card keeps Verbatim's small size.
"""

import io
import zipfile
from dataclasses import dataclass, field

from lxml import etree

W = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"

PARA_ROLE = {
    "heading 1": "pocket", "heading 2": "hat", "heading 3": "block", "heading 4": "tag",
    "pocket": "pocket", "hat": "hat", "block": "block",
    "tag": "tag", "tags": "tag", "debate tag": "tag",
    "block headings": "block", "block heading": "block", "block title": "block",
    "hidden block header": "block",
    "analytic": "analytic", "analytics": "analytic",
    "undertag": "undertag",
}
UNDERLINE_STYLES = {"underline", "styleunderline", "style underline", "debate underline",
                    "debate highlighted", "dotted underline", "style bold underline"}
CITE_STYLES = {"style13ptbold", "style 13 pt bold", "cite", "author-date",
               "style style bold + 12 pt"}


@dataclass
class Run:
    text: str
    underline: bool = False
    emphasis: bool = False
    cite: bool = False
    highlight: str = ""
    size: float = 11.0
    bold: bool = False

    def marks(self):
        return (self.underline, self.emphasis, self.cite, self.highlight, self.size, self.bold)


@dataclass
class Block:
    role: str  # pocket, hat, block, tag, analytic, undertag or para
    runs: list = field(default_factory=list)

    @property
    def text(self) -> str:
        return "".join(r.text for r in self.runs)


class Styles:
    def __init__(self, xml: bytes | None):
        self.name, self.size, self.based, self.kind = {}, {}, {}, {}
        self.bold, self.underline = {}, {}
        self.default_size = 11.0
        if not xml:
            return
        root = etree.fromstring(xml)
        dd = root.find(f"{W}docDefaults/{W}rPrDefault/{W}rPr/{W}sz")
        if dd is not None:
            self.default_size = _half_points(dd)
        for st in root.iter(f"{W}style"):
            sid = st.get(f"{W}styleId")
            n = st.find(f"{W}name")
            self.name[sid] = (n.get(f"{W}val") if n is not None else sid or "").lower()
            self.kind[sid] = st.get(f"{W}type")
            b = st.find(f"{W}basedOn")
            self.based[sid] = b.get(f"{W}val") if b is not None else None
            rpr = st.find(f"{W}rPr")
            if rpr is not None:
                sz = rpr.find(f"{W}sz")
                if sz is not None:
                    self.size[sid] = _half_points(sz)
                if _on(rpr.find(f"{W}b")):
                    self.bold[sid] = True
                u = rpr.find(f"{W}u")
                if u is not None and u.get(f"{W}val", "single") != "none":
                    self.underline[sid] = True

    def chain(self, sid):
        seen = 0
        while sid and seen < 8:
            yield sid
            sid = self.based.get(sid)
            seen += 1

    def size_of(self, sid):
        for s in self.chain(sid):
            if s in self.size:
                return self.size[s]
        return None

    def para_role(self, sid):
        for s in self.chain(sid):
            role = PARA_ROLE.get(self.name.get(s, ""))
            if role:
                return role
            if "analytic" in self.name.get(s, ""):
                return "analytic"
        return "para"

    def char_marks(self, sid):
        """Underline, emphasis and cite for a character style, through its basedOn chain."""
        u = e = c = False
        for s in self.chain(sid):
            n = self.name.get(s, "").replace(" char", "")
            key = (s or "").lower()
            if "emphasis" in n:
                e = True
            if n in UNDERLINE_STYLES or key in UNDERLINE_STYLES or self.underline.get(s):
                u = True
            if n in CITE_STYLES or key in CITE_STYLES or "13 pt bold" in n or "13ptbold" in key:
                c = True
        return u, e, c


def _half_points(el) -> float:
    try:
        return int(el.get(f"{W}val")) / 2
    except (TypeError, ValueError):
        return 11.0


def _on(el) -> bool:
    return el is not None and el.get(f"{W}val", "true") not in ("0", "false", "off")


T, TAB, BR, CR, NBH = (f"{W}t", f"{W}tab", f"{W}br", f"{W}cr", f"{W}noBreakHyphen")
RPR, RSTYLE, U, HL, SHD, B, SZ = (f"{W}rPr", f"{W}rStyle", f"{W}u", f"{W}highlight", f"{W}shd",
                                  f"{W}b", f"{W}sz")
SKIP_PARENTS = {f"{W}del", f"{W}moveFrom"}


def parse(data: bytes) -> list[Block]:
    z = zipfile.ZipFile(io.BytesIO(data))
    names = set(z.namelist())
    styles = Styles(z.read("word/styles.xml") if "word/styles.xml" in names else None)
    root = etree.fromstring(z.read("word/document.xml"))
    body = root.find(f"{W}body")
    blocks = []
    if body is None:
        return blocks
    marks_cache = {}

    def char_marks(rsid):
        if rsid not in marks_cache:
            u, e, c = styles.char_marks(rsid)
            bold = any(styles.bold.get(x) for x in styles.chain(rsid))
            marks_cache[rsid] = (u, e, c, bold, styles.size_of(rsid))
        return marks_cache[rsid]

    para_cache = {}
    for p in body.iter(f"{W}p"):
        ppr = p.find(f"{W}pPr")
        psid = None
        ol = None
        if ppr is not None:
            ps = ppr.find(f"{W}pStyle")
            psid = ps.get(f"{W}val") if ps is not None else None
            ol = ppr.find(f"{W}outlineLvl")
        key = psid or "Normal"
        if key not in para_cache:
            para_cache[key] = (styles.para_role(key), styles.size_of(key) or styles.default_size,
                               any(styles.bold.get(s) for s in styles.chain(psid)))
        role, psize, pbold = para_cache[key]
        if role == "para" and ol is not None:
            role = {"0": "pocket", "1": "hat", "2": "block", "3": "tag"}.get(ol.get(f"{W}val"), "para")
        block = Block(role)
        runs = block.runs
        for r in p.iter(f"{W}r"):
            if r.getparent().tag in SKIP_PARENTS:
                continue
            u = e = c = False
            size = None
            hl = ""
            bold = pbold
            rsize = None
            parts = []
            for ch in r:
                tag = ch.tag
                if tag == T:
                    parts.append(ch.text or "")
                elif tag == RPR:
                    for pr in ch:
                        t2 = pr.tag
                        if t2 == RSTYLE:
                            u, e, c, sbold, rsize = char_marks(pr.get(f"{W}val"))
                            bold = bold or sbold
                        elif t2 == U:
                            u = pr.get(f"{W}val", "single") != "none"
                        elif t2 == HL:
                            v = pr.get(f"{W}val", "none")
                            if v != "none":
                                hl = v
                        elif t2 == SHD and not hl:
                            f = pr.get(f"{W}fill", "auto")
                            if f not in ("auto", "FFFFFF", "ffffff"):
                                hl = "#" + f.lower()
                        elif t2 == B:
                            bold = _on(pr)
                        elif t2 == SZ:
                            size = _half_points(pr)
                elif tag in (TAB, BR, CR):
                    parts.append(" ")
                elif tag == NBH:
                    parts.append("-")
            if not parts:
                continue
            text = "".join(parts)
            if not text:
                continue
            if size is None:
                size = rsize or psize
            if runs:
                last = runs[-1]
                if (last.underline, last.emphasis, last.cite, last.highlight, last.size, last.bold) == (u, e, c, hl, size, bold):
                    last.text += text
                    continue
            runs.append(Run(text, u, e, c, hl, size, bold))
        blocks.append(block)
    return blocks
