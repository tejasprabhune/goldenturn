"""Blocks to cards, file paths to round metadata, and cites to author and year."""

import hashlib
import re
from dataclasses import dataclass, field

from docx import Block, Run

MIN_BODY = 150  # characters; below this a tag is an analytic, not a card


@dataclass
class Card:
    index: int
    pocket: str
    hat: str
    block: str
    tag: str
    cite: list = field(default_factory=list)  # runs of the cite paragraph
    body: list = field(default_factory=list)  # paragraphs, each a list of runs

    @property
    def body_text(self) -> str:
        return "\n".join("".join(r.text for r in p) for p in self.body)

    @property
    def cite_text(self) -> str:
        return "".join(r.text for r in self.cite).strip()

    @property
    def cite_short(self) -> str:
        """The cite run (author and year); without one, the cite paragraph up to its year."""
        short = "".join(r.text for r in self.cite if r.cite).strip()
        if short:
            return short[:80]
        m = YEAR_AT.search(self.cite_text[:80])
        return self.cite_text[: m.end()].strip() if m else ""

    @property
    def underlined(self) -> str:
        return " ".join(r.text for p in self.body for r in p if r.underline or r.emphasis)

    @property
    def highlighted(self) -> str:
        return " ".join(r.text for p in self.body for r in p if r.highlight)

    def text_hash(self) -> str:
        return hashlib.sha1(normalize(self.body_text).encode()).hexdigest()


def normalize(text: str) -> str:
    return re.sub(r"[^a-z0-9]+", " ", text.lower()).strip()


def _is_cite_para(runs: list[Run]) -> bool:
    if any(r.cite for r in runs):
        return True
    # Direct formatting in place of the cite style: a bold opening run with a year in it.
    head = next((r for r in runs if r.text.strip()), None)
    return bool(head and head.bold and head.size >= 12 and YEAR_AT.search(head.text))


def split(blocks: list[Block]) -> list[Card]:
    cards, path, cur = [], ["", "", ""], None
    for b in blocks:
        if b.role in ("pocket", "hat", "block"):
            lvl = ("pocket", "hat", "block").index(b.role)
            path[lvl] = b.text.strip()
            for i in range(lvl + 1, 3):
                path[i] = ""
            cur = None
        elif b.role == "tag":
            cur = Card(len(cards), *path, b.text.strip())
            cards.append(cur)
        elif b.role in ("analytic",):
            cur = None
        elif cur is not None:
            if not b.runs:
                continue
            if not cur.cite and not cur.body and _is_cite_para(b.runs):
                cur.cite = b.runs
            else:
                cur.body.append(b.runs)
    return [c for c in cards if len(c.body_text) >= MIN_BODY]


ROUNDS = {"Doubles": 1, "Triples": 1, "Octas": 2, "Octofinals": 2, "Quarters": 3,
          "Quarterfinals": 3, "Semis": 4, "Semifinals": 4, "Finals": 5}
PATH = re.compile(
    r"^(?P<caselist>[a-z]+)(?P<season>\d{2})/(?P<school>[^/]+)/(?P<team>[^/]+)/"
    r"(?P=school)-(?P=team)-(?P<side>Aff|Neg)-(?P<rest>.+)\.docx$")
ROUND_AT_END = re.compile(
    r"-(?P<round>Round-\d+|Doubles|Triples|Octas|Octofinals|Quarters|Quarterfinals|Semis|"
    r"Semifinals|Finals|All-Rounds)$", re.I)

TOURNAMENTS = [
    ("Northwestern", r"northwestern|coon|\bnu\b(?!so)"), ("NUSO", r"\bnuso\b"),
    ("Kentucky", r"kentucky|patterson|\buk\b|roses|\buky\b"), ("Gonzaga", r"gonzaga|\bgu\b"),
    ("Minnesota", r"minnesota|\bumn\b"), ("Harvard", r"harvard|\bhrvrd\b"),
    ("Wake Forest", r"wake|shirley|\bwfu\b|fall.champ"), ("Gotham", r"gotham"),
    ("Texas", r"texas|\but\b"), ("Georgetown", r"georgetown|\bgtown\b"),
    ("Navy", r"navy|usna|crowe"), ("Missouri State", r"mo.?state|missouri.state|\bmsu\b"),
    ("Houston", r"houston"), ("Binghamton", r"binghamton|schatz"), ("Dartmouth", r"dartmouth"),
    ("Weber", r"weber"), ("UNLV", r"unlv"), ("Indiana", r"indiana"), ("Emory", r"emory(?!.*ada)"),
    ("Pittsburgh", r"pitt"), ("Georgia State", r"georgia.state|\bgsu\b"), ("Big Tent", r"big.tent"),
    ("ADA", r"\bada\b"), ("CEDA", r"\bceda\b"), ("NDT", r"\bndt\b"),
]


def _tournament(raw: str) -> str:
    t = re.sub(r"[-_.]+", " ", raw).lower()
    t = re.sub(r"^\s*\d+\s*", "", t)
    for name, rx in TOURNAMENTS:
        if re.search(rx, t):
            return name
    return "Other"


def doc_meta(path: str) -> dict:
    """Season, school, team, side, tournament and round from a caselist file path."""
    m = PATH.match(path)
    if not m:
        return {"caselist": path.split("/")[0], "season": None, "school": None, "team": None,
                "side": None, "tournament_raw": None, "tournament": "Other", "round": None,
                "round_depth": 0, "all_rounds": False}
    rest = m.group("rest")
    rm = ROUND_AT_END.search(rest)
    rnd = rm.group("round") if rm else None
    traw = rest[: rm.start()] if rm else rest
    caselist = m.group("caselist")
    return {
        "caselist": caselist + m.group("season"),
        "event": {"ndtceda": "NDT-CEDA", "hspolicy": "HS policy", "hsld": "LD",
                  "nfald": "NFA-LD", "hspf": "PF"}.get(caselist, caselist),
        "season": 2000 + int(m.group("season")),  # ndtceda26 is 2026-27, keyed by its start year
        "school": m.group("school"), "team": m.group("team"), "side": m.group("side"),
        "tournament_raw": traw, "tournament": _tournament(traw),
        "round": (rnd or "").replace("-", " ") or None,
        "round_depth": ROUNDS.get((rnd or "").capitalize(), 0),
        "all_rounds": bool(rnd and rnd.lower() == "all-rounds") or "all-tournaments" in rest.lower(),
    }


YEAR_AT = re.compile(r"(?<![\d/-])(?:['’‘]\s?)?(\d{4}|\d{1,2})(?![\d/-])")
TITLES = re.compile(r"^(?:\d?[a-z]{2,3}\s+)?(dr|prof|professor|mr|ms|mrs|sir|judge|justice)\.?\s+", re.I)
SUFFIX = re.compile(r"\b(jr|sr|ii|iii|iv|et al)\.?$", re.I)


def parse_cite(short: str, season_end: int) -> tuple[str | None, int | None]:
    """'Dr. Anna Stansbury 24' gives ('Stansbury', 2024); 'McCann and Lovell, 20' gives
    ('McCann', 2020); 'Kotz ’25' gives ('Kotz', 2025); 'Gordon 9-22' gives ('Gordon', None)."""
    s = short.strip().strip("[(").strip()
    m = next((m for m in YEAR_AT.finditer(s) if re.search(r"[^\W\d_]", s[: m.start()])), None)
    who = s[: m.start()] if m else s
    who = TITLES.sub("", who.strip(" ,.;:–-[(’'"))
    first = re.split(r"\s*(?:\band\b|&|,|\bet al\b)\s*", who)[0].strip()
    first = SUFFIX.sub("", first).strip(" ,.")
    words = [w for w in first.split() if re.search(r"[^\W\d_]{2}", w) and not w.endswith(".")]
    author = words[-1].strip(" ,.;:’'") if words else None
    if not m:
        return author, None
    y = int(m.group(1))
    if y < 100:
        y = 2000 + y if y <= (season_end % 100) + 1 else 1900 + y
    if not (1800 <= y <= season_end + 1):
        y = None
    return author, y
