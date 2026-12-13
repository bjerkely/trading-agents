"""TC2000-style screener formula parser and evaluator.

Formulas are boolean expressions evaluated on the latest daily bar. The
implementation is a small lexer + recursive-descent parser; no Python ``eval``
is involved. Numeric nodes evaluate to a series aligned with the symbol's bars
so previous-bar offsets and crossovers work naturally.

Supported examples:
    C / C5 >= 1.15 AND C >= 3 AND MINV3.1 >= 100000
    CROSSOVER(C, EMA(C, 21)) AND RSI(14) > 50
    C > HHV(C, 20) AND V > AVGV20 * 1.5
    /* block comments may span lines */ COUNT(H > HHV(H, 21)[1], 20) >= 1
"""

from __future__ import annotations

import math
import re
from collections import deque
from dataclasses import dataclass
from math import isfinite

MAX_LENGTH = 1000
MAX_NODES = 500
MAX_DEPTH = 40
MAX_PERIOD = 500

_NUMBER_RE = re.compile(r"\d+(?:\.\d+)?")
_LEADING_DECIMAL_RE = re.compile(r"\.\d+")
_IDENT_RE = re.compile(r"[A-Za-z_][A-Za-z0-9_]*")
_PRICE_VARS = {"O", "H", "L", "C", "V", "A"}
_CAMMOTRADER_DEFAULTS = {
    "lookback": 14,
    "atrLength": 14,
    "atrMultiplier": 2.5,
    "fastAtrPeriod": 5,
    "fastAtrMultiplier": 0.5,
    "slowAtrPeriod": 10,
    "slowAtrMultiplier": 3.0,
    "emaLength": 9,
    "smaLength": 20,
}
_ROW_VARS = {"RS", "RSI_ROC", "OBV_SPIKE_RSI", "OBV_SPIKE", "CATR",
             "MCAP", "CHG1D", "CHG1M", "BETA",
             "CMF_BULL_DIV_COUNT",
             "EP9_BULL_1M", "EP9_BEAR_1M", "EP9_TOTAL_1M",
             "EP9_BULL_3M", "EP9_BEAR_3M", "EP9_TOTAL_3M",
             "EP9_BULL_6M", "EP9_BEAR_6M", "EP9_TOTAL_6M",
             "EP9_BULL_1Y", "EP9_BEAR_1Y", "EP9_TOTAL_1Y",
             "SUGAR_BABY_SCORE"}
_HISTORICAL_VARS = {"RSI_ROC", "OBV_SPIKE_RSI", "OBV_SPIKE", "CATR"}
_DSS_BOOL_VARS = {"DSS_BULL", "DSS_BEAR", "DSS_OVERBOUGHT", "DSS_OVERSOLD"}
_PRICE_OFFSET_RE = re.compile(r"^([OHLCVA])(\d+)$")
_TR_OFFSET_RE = re.compile(r"^TR(\d+)$")
_INDICATOR_RE = re.compile(
    r"^(AVG[CV]|SMA|EMA|RSI|ATR|ADR|ZVR|MINV|MAXV)(\d+)$"
)

VARIABLES = [
    {"name": "O", "type": "number", "description": "Open"},
    {"name": "H", "type": "number", "description": "High"},
    {"name": "L", "type": "number", "description": "Low"},
    {"name": "C", "type": "number", "description": "Close"},
    {"name": "V", "type": "number", "description": "Volume"},
    {"name": "A", "type": "number", "description": "Adjusted close"},
    {"name": "C1", "type": "number", "description": "Close 1 bar ago"},
    {"name": "C5", "type": "number", "description": "Close 5 bars ago"},
    {"name": "AVGC20", "type": "number", "description": "20-bar average close"},
    {"name": "AVGV20", "type": "number", "description": "20-bar average volume"},
    {"name": "RSI14", "type": "number", "description": "14-bar RSI"},
    {"name": "ATR14", "type": "number", "description": "14-bar ATR"},
    {"name": "ADR20", "type": "number", "description": "20-bar average daily range (%): mean of 100 * (H - L) / L"},
    {"name": "ZVR30", "type": "number", "description": "Volume / average prior 30-session volume × 100"},
    {"name": "MINV3", "type": "number", "description": "3-bar minimum volume"},
    {"name": "TR", "type": "number", "description": "True range"},
    {"name": "WC", "type": "number", "description": "Weekly close"},
    {"name": "WO", "type": "number", "description": "Weekly open"},
    {"name": "WH", "type": "number", "description": "Weekly high"},
    {"name": "WL", "type": "number", "description": "Weekly low"},
    {"name": "WV", "type": "number", "description": "Weekly volume"},
    {"name": "WTR", "type": "number", "description": "Weekly true range"},
    {"name": "WROC1", "type": "number", "description": "1-week percentage change"},
    {"name": "WAVGC20", "type": "number", "description": "20-week average close"},
    {"name": "WRSI14", "type": "number", "description": "14-week RSI"},
    {"name": "RS", "type": "number", "description": "Relative-strength rating (1–99)"},
    {"name": "RSI_ROC", "type": "number", "description": "RSI(3) of ROC(1) on adjusted close"},
    {"name": "OBV_SPIKE_RSI", "type": "number", "description": "RSI(2) of ROC(1) of RSI(3) of OBV"},
    {"name": "OBV_SPIKE", "type": "number", "description": "1 when OBV_SPIKE_RSI > 90, otherwise 0"},
    {"name": "CATR", "type": "number", "description": "(C - C1) / ATR(14)[1]"},
    {"name": "ROC1", "type": "number", "description": "1-bar percentage change"},
    {"name": "MCAP", "type": "number", "description": "Market cap"},
    {"name": "CHG1D", "type": "number", "description": "1-day change (%)"},
    {"name": "CHG1M", "type": "number", "description": "1-month change (%)"},
    {"name": "BETA", "type": "number", "description": "1-year beta"},
    {"name": "CMF_BULL_DIV_COUNT", "type": "number", "description": "Bullish CMF divergences in the last 100 bars"},
    {"name": "EP9_BULL_1M", "type": "number", "description": "Bullish 9M+ 4% days in 1M"},
    {"name": "EP9_BEAR_1M", "type": "number", "description": "Bearish 9M+ 4% days in 1M"},
    {"name": "EP9_TOTAL_1M", "type": "number", "description": "Bullish+bearish EP9 days in 1M"},
    {"name": "EP9_BULL_3M", "type": "number", "description": "Bullish 9M+ 4% days in 3M"},
    {"name": "EP9_BEAR_3M", "type": "number", "description": "Bearish 9M+ 4% days in 3M"},
    {"name": "EP9_TOTAL_3M", "type": "number", "description": "Bullish+bearish EP9 days in 3M"},
    {"name": "EP9_BULL_6M", "type": "number", "description": "Bullish 9M+ 4% days in 6M"},
    {"name": "EP9_BEAR_6M", "type": "number", "description": "Bearish 9M+ 4% days in 6M"},
    {"name": "EP9_TOTAL_6M", "type": "number", "description": "Bullish+bearish EP9 days in 6M"},
    {"name": "EP9_BULL_1Y", "type": "number", "description": "Bullish 9M+ 4% days in 1Y"},
    {"name": "EP9_BEAR_1Y", "type": "number", "description": "Bearish 9M+ 4% days in 1Y"},
    {"name": "EP9_TOTAL_1Y", "type": "number", "description": "Bullish+bearish EP9 days in 1Y"},
    {"name": "SUGAR_BABY_SCORE", "type": "number", "description": "Sum of EP9 totals across 1M/3M/6M/1Y"},
    {"name": "STOCH_K", "type": "number", "description": "Stochastic %K (14-period, 3-SMA smoothing)"},
    {"name": "STOCH_D", "type": "number", "description": "Stochastic %D (3-SMA of %K)"},
    {"name": "DSS", "type": "number", "description": "DSS Bressert value (0–100, 10/9 daily smoothing)"},
    {"name": "DSS_TRIGGER", "type": "number", "description": "5-EMA trigger line of DSS"},
    {"name": "DSS_BULL", "type": "bool", "description": "DSS crosses above its trigger on the current bar"},
    {"name": "DSS_BEAR", "type": "bool", "description": "DSS crosses below its trigger on the current bar"},
    {"name": "DSS_OVERBOUGHT", "type": "bool", "description": "DSS above 80"},
    {"name": "DSS_OVERSOLD", "type": "bool", "description": "DSS below 20"},
]

FUNCTIONS = [
    {"name": "SMA", "signature": "SMA(n) or SMA(series, n)", "type": "number"},
    {"name": "EMA", "signature": "EMA(n) or EMA(series, n)", "type": "number"},
    {"name": "RSI", "signature": "RSI(n) or RSI(series, n)", "type": "number"},
    {"name": "ATR", "signature": "ATR(n)", "type": "number"},
    {"name": "ADR", "signature": "ADR(n)", "type": "number"},
    {"name": "ZVR", "signature": "ZVR(n)", "type": "number"},
    {"name": "CMF", "signature": "CMF(n)", "type": "number"},
    {"name": "HMA", "signature": "HMA(series, n)", "type": "number"},
    {"name": "MINV", "signature": "MINV(n)", "type": "number"},
    {"name": "MAXV", "signature": "MAXV(n)", "type": "number"},
    {"name": "AVGV", "signature": "AVGV(n)", "type": "number"},
    {"name": "AVGC", "signature": "AVGC(n)", "type": "number"},
    {"name": "HHV", "signature": "HHV(series, n)", "type": "number"},
    {"name": "LLV", "signature": "LLV(series, n)", "type": "number"},
    {"name": "ABS", "signature": "ABS(x)", "type": "number"},
    {"name": "MAX", "signature": "MAX(a, b)", "type": "number"},
    {"name": "MIN", "signature": "MIN(a, b)", "type": "number"},
    {"name": "CROSSOVER", "signature": "CROSSOVER(a, b)", "type": "bool"},
    {"name": "CROSSUNDER", "signature": "CROSSUNDER(a, b)", "type": "bool"},
    {"name": "CROSSES_UP", "signature": "CROSSES_UP(series) or CROSSES_UP(a, b)", "type": "bool"},
    {"name": "CROSSES_DOWN", "signature": "CROSSES_DOWN(series) or CROSSES_DOWN(a, b)", "type": "bool"},
    {"name": "BETWEEN", "signature": "BETWEEN(value, low, high)", "type": "bool"},
    {"name": "OUTSIDE", "signature": "OUTSIDE(value, low, high)", "type": "bool"},
    {"name": "COUNT", "signature": "COUNT(condition, n)", "type": "number"},
    {"name": "CONSECUTIVE", "signature": "CONSECUTIVE(condition, n)", "type": "bool"},
    {"name": "WITHIN", "signature": "WITHIN(condition, n)", "type": "bool"},
    {"name": "WEIGHTED_COUNT", "signature": "WEIGHTED_COUNT(condition, lookback, halfLife)", "type": "number"},
    {"name": "ROC", "signature": "ROC(n)", "type": "number"},
    {"name": "IF", "signature": "IF(condition, a, b)", "type": "same as a/b"},
]

EXAMPLES = [
    {
        "label": "Global price, liquidity and daily range",
        "formula": "C >= 1.0 AND MINV3.1 >= 100000 AND ADR(20) >= 3.0",
    },
    {
        "label": "Higher Lows",
        "formula": (
            "SMA(C, 10) > SMA(C, 89) "
            "AND C > SMA(C, 200) "
            "AND L > L[1] "
            "AND ABS(C - O) / ATR(14)[1] <= 0.3 "
            "AND ABS(C[1] - O[1]) / ATR(14)[2] <= 0.3 "
            "AND ABS((C - C[1]) / ATR(14)[1]) < 0.6 "
            "AND ABS((C[1] - C[2]) / ATR(14)[2]) < 0.6"
        ),
    },
    {
        "label": "Gap-up extreme volume",
        "formula": "O / H1 >= 1.04 AND C / C1 >= 1.04 AND V >= 1000000 AND ZVR30 >= 200",
    },
    {
        "label": "CMF bullish divergence count",
        "formula": "CMF_BULL_DIV_COUNT >= 2",
    },
    {
        "label": "Stochastic bull cross from oversold",
        "formula": "CROSSOVER(STOCH_K, STOCH_D) AND STOCH_K < 20",
    },
    {
        "label": "DSS oversold with CMF accumulation",
        "formula": "DSS < 25 AND CMF(20) > 0",
    },
    {
        "label": "Close crosses above the 55-day SMA",
        "formula": "CROSSES_UP(SMA(55)) AND CMF(20) > 0",
    },
    {
        "label": "Recent DSS bull cross below 70",
        "formula": "WITHIN(DSS_BULL, 5) AND DSS < 70",
    },
    {
        "label": "Ants 15",
        "formula": "c/c5>=1.15 and c>=3 and minv3.1>=100000",
    },
    {
        "label": "Ants 15 bear",
        "formula": "c/c5<=.85 and c>=5",
    },
    {
        "label": "Ants TTT",
        "formula": "CONSECUTIVE(BETWEEN(ROC1, -1.5, 1.5), 3) AND C >= 3 AND MINV3.1 >= 100000",
    },
    {
        "label": "Ants TT",
        "formula": "CONSECUTIVE(BETWEEN(ROC1, -1.5, 1.5), 2) AND C >= 3 AND MINV3.1 >= 100000",
    },
    {
        "label": "Weekly close above 20-week average",
        "formula": "WC > WAVGC20",
    },
    {
        "label": "Above 20-day average on volume",
        "formula": "C > AVGC20 AND V > AVGV20 * 1.5",
    },
    {
        "label": "Price in range",
        "formula": "BETWEEN(C, 3, 20) AND C/C5 >= 1.15",
    },
    {
        "label": "Outside RS range",
        "formula": "OUTSIDE(RS, 20, 80)",
    },
    {
        "label": "Daily change in range, 3 bars in a row",
        "formula": "CONSECUTIVE(BETWEEN(ROC1, -1.5, 1.5), 3)",
    },
    {
        "label": "Daily change in range, 5 bars ending yesterday",
        "formula": "CONSECUTIVE(BETWEEN(ROC1, -1.5, 1.5)[1], 5)",
    },
    {
        "label": "3-bar run within last 10 bars",
        "formula": "WITHIN(CONSECUTIVE(BETWEEN(ROC1, -1.5, 1.5), 3), 10)",
    },
    {
        "label": "EMA cross with RSI confirmation",
        "formula": "CROSSOVER(C, EMA(C, 21)) AND RSI(14) > 50",
    },
    {
        "label": "Breakout above 20-bar high",
        "formula": "C > HHV(C, 20)[1] AND V > AVGV20",
    },
    {
        "label": "Linda green dot + OBV spike, quiet next bar",
        "formula": (
            "RSI_ROC[1] > 70 AND OBV_SPIKE[1] > 0 "
            "AND ABS(CATR) <= 0.5"
        ),
    },
]


class FormulaError(ValueError):
    """Invalid formula with an optional character position."""

    def __init__(self, message: str, position: int = 0):
        super().__init__(message)
        self.message = message
        self.position = max(0, int(position))


@dataclass
class Token:
    kind: str
    value: str
    position: int


@dataclass
class NumberNode:
    value: float
    position: int


@dataclass
class VariableNode:
    name: str
    position: int


@dataclass
class CallNode:
    name: str
    args: list
    position: int


@dataclass
class OffsetNode:
    node: object
    bars: int
    position: int


@dataclass
class UnaryNode:
    op: str
    node: object
    position: int


@dataclass
class BinaryNode:
    op: str
    left: object
    right: object
    position: int


@dataclass
class CompareNode:
    op: str
    left: object
    right: object
    position: int


@dataclass
class BoolNode:
    op: str
    left: object
    right: object
    position: int


@dataclass
class NotNode:
    node: object
    position: int


@dataclass
class CompiledFormula:
    source: str
    ast: object
    kind: str


def _tokenize(text: str) -> list[Token]:
    tokens: list[Token] = []
    pos = 0
    length = len(text)
    while pos < length:
        ch = text[pos]
        if ch.isspace():
            pos += 1
            continue
        if ch == "/" and text.startswith("/*", pos):
            end = text.find("*/", pos + 2)
            if end < 0:
                raise FormulaError("unterminated comment", pos)
            pos = end + 2
            continue
        if ch.isdigit():
            match = _NUMBER_RE.match(text, pos)
            assert match is not None
            tokens.append(Token("NUMBER", match.group(0), pos))
            pos = match.end()
            continue
        if ch.isalpha() or ch == "_":
            match = _IDENT_RE.match(text, pos)
            assert match is not None
            tokens.append(Token("IDENT", match.group(0), pos))
            pos = match.end()
            continue
        two = text[pos:pos + 2]
        if two in (">=", "<=", "<>", "!=", "==", "&&", "||"):
            tokens.append(Token("OP", two, pos))
            pos += 2
            continue
        if ch in "+-*/%><=!":
            tokens.append(Token("OP", ch, pos))
            pos += 1
            continue
        if ch == "(":
            tokens.append(Token("LPAREN", ch, pos))
        elif ch == ")":
            tokens.append(Token("RPAREN", ch, pos))
        elif ch == "[":
            tokens.append(Token("LBRACKET", ch, pos))
        elif ch == "]":
            tokens.append(Token("RBRACKET", ch, pos))
        elif ch == ",":
            tokens.append(Token("COMMA", ch, pos))
        elif ch == ".":
            prev = tokens[-1] if tokens else None
            if pos + 1 < length and text[pos + 1].isdigit() \
                    and (prev is None or prev.kind not in (
                        "IDENT", "RPAREN", "RBRACKET", "NUMBER")):
                match = _LEADING_DECIMAL_RE.match(text, pos)
                assert match is not None
                tokens.append(Token("NUMBER", match.group(0), pos))
                pos = match.end()
                continue
            tokens.append(Token("DOT", ch, pos))
        else:
            raise FormulaError(f"unexpected character {ch!r}", pos)
        pos += 1
    tokens.append(Token("EOF", "", length))
    return tokens


class _Parser:
    def __init__(self, text: str):
        self.text = text
        self.tokens = _tokenize(text)
        self.index = 0
        self.nodes = 0

    def peek(self) -> Token:
        return self.tokens[self.index]

    def take(self) -> Token:
        token = self.tokens[self.index]
        self.index += 1
        return token

    def match(self, kind: str, value: str | None = None) -> Token | None:
        token = self.peek()
        if token.kind != kind:
            return None
        if value is not None and token.value.upper() != value.upper():
            return None
        return self.take()

    def expect(self, kind: str, message: str) -> Token:
        token = self.match(kind)
        if token is None:
            raise FormulaError(message, self.peek().position)
        return token

    def parse(self):
        if not self.text.strip():
            raise FormulaError("formula is empty", 0)
        node = self.parse_or()
        if self.peek().kind != "EOF":
            raise FormulaError(
                f"unexpected token {self.peek().value!r}", self.peek().position)
        return node

    def _new(self, node):
        self.nodes += 1
        if self.nodes > MAX_NODES:
            raise FormulaError("formula is too complex", 0)
        return node

    def parse_or(self):
        node = self.parse_and()
        while True:
            token = self.peek()
            if token.kind == "OP" and token.value == "||":
                self.take()
            elif token.kind == "IDENT" and token.value.upper() == "OR":
                self.take()
            else:
                break
            right = self.parse_and()
            node = self._new(BoolNode("or", node, right, token.position))
        return node

    def parse_and(self):
        node = self.parse_not()
        while True:
            token = self.peek()
            if token.kind == "OP" and token.value == "&&":
                self.take()
            elif token.kind == "IDENT" and token.value.upper() == "AND":
                self.take()
            else:
                break
            right = self.parse_not()
            node = self._new(BoolNode("and", node, right, token.position))
        return node

    def parse_not(self):
        token = self.peek()
        if (token.kind == "OP" and token.value == "!") \
                or (token.kind == "IDENT" and token.value.upper() == "NOT"):
            self.take()
            return self._new(NotNode(self.parse_not(), token.position))
        return self.parse_compare()

    def parse_compare(self):
        node = self.parse_add()
        token = self.peek()
        if token.kind == "IDENT" and token.value.upper() in ("BETWEEN", "OUTSIDE"):
            self.take()
            low = self.parse_add()
            and_token = self.peek()
            if not (and_token.kind == "IDENT"
                    and and_token.value.upper() == "AND"):
                raise FormulaError(
                    f"{token.value.upper()} expects: value {token.value.upper()} low AND high",
                    and_token.position)
            self.take()
            high = self.parse_add()
            return self._new(CallNode(token.value.upper(),
                                      [node, low, high], token.position))
        if token.kind == "OP" and token.value in (
                ">", ">=", "<", "<=", "=", "==", "!=", "<>"):
            self.take()
            right = self.parse_add()
            node = self._new(CompareNode(token.value, node, right, token.position))
        return node

    def parse_add(self):
        node = self.parse_mul()
        while True:
            token = self.peek()
            if token.kind == "OP" and token.value in ("+", "-"):
                self.take()
                right = self.parse_mul()
                node = self._new(BinaryNode(token.value, node, right, token.position))
            else:
                break
        return node

    def parse_mul(self):
        node = self.parse_unary()
        while True:
            token = self.peek()
            if token.kind == "OP" and token.value in ("*", "/", "%"):
                self.take()
                right = self.parse_unary()
                node = self._new(BinaryNode(token.value, node, right, token.position))
            else:
                break
        return node

    def parse_unary(self):
        token = self.peek()
        if token.kind == "OP" and token.value in ("+", "-"):
            self.take()
            return self._new(UnaryNode(token.value, self.parse_unary(), token.position))
        return self.parse_postfix()

    def parse_postfix(self):
        node = self.parse_primary()
        while True:
            token = self.peek()
            if token.kind == "DOT" or token.kind == "LBRACKET":
                self.take()
                number = self.expect("NUMBER", "expected a bar offset")
                try:
                    bars = int(number.value)
                except ValueError:
                    raise FormulaError("bar offset must be an integer", number.position) from None
                if number.value not in (str(bars), f"{bars}.0"):
                    raise FormulaError("bar offset must be an integer", number.position)
                if token.kind == "LBRACKET":
                    self.expect("RBRACKET", "expected ] after bar offset")
                node = self._new(OffsetNode(node, bars, token.position))
            else:
                break
        return node

    def parse_primary(self):
        token = self.peek()
        if token.kind == "NUMBER":
            self.take()
            return self._new(NumberNode(float(token.value), token.position))
        if token.kind == "IDENT":
            self.take()
            name = token.value
            if self.match("LPAREN"):
                args = []
                if self.peek().kind != "RPAREN":
                    while True:
                        args.append(self.parse_or())
                        if not self.match("COMMA"):
                            break
                self.expect("RPAREN", "expected ) after function arguments")
                return self._new(CallNode(name.upper(), args, token.position))
            return self._new(VariableNode(name.upper(), token.position))
        if self.match("LPAREN"):
            node = self.parse_or()
            self.expect("RPAREN", "expected )")
            return node
        raise FormulaError(f"unexpected token {token.value!r}", token.position)


def _variable_kind(name: str) -> str:
    name = name.upper()
    if name in _DSS_BOOL_VARS:
        return "bool"
    if name.startswith("W") and len(name) > 1:
        return _variable_kind(name[1:])
    if name in ("DSS", "DSS_TRIGGER", "STOCH_K", "STOCH_D"):
        return "number"
    if name in _PRICE_VARS or name in _ROW_VARS or name in ("ROC1", "TR"):
        return "number"
    match = _PRICE_OFFSET_RE.match(name)
    if match:
        if int(match.group(2)) < 0:
            raise FormulaError("bar offset must be >= 0")
        return "number"
    if _TR_OFFSET_RE.match(name):
        return "number"
    match = _INDICATOR_RE.match(name)
    if match:
        period = int(match.group(2))
        if not 1 <= period <= MAX_PERIOD:
            raise FormulaError(f"period must be from 1 to {MAX_PERIOD}")
        return "number"
    raise FormulaError(f"unknown variable {name}")


def _check_period(node) -> None:
    literal = node
    sign = 1
    while isinstance(literal, UnaryNode):
        if literal.op == "-":
            sign *= -1
        literal = literal.node
    if isinstance(literal, NumberNode):
        value = sign * literal.value
        if not float(value).is_integer() or not 1 <= value <= MAX_PERIOD:
            raise FormulaError(
                f"period must be an integer from 1 to {MAX_PERIOD}", node.position)


def _check_positive(node) -> None:
    if isinstance(node, NumberNode) and node.value <= 0:
        raise FormulaError("value must be greater than zero", node.position)


def _check_call(node: CallNode) -> str:
    name = node.name
    args = node.args
    kinds = [_infer(arg) for arg in args]
    if name in ("SMA", "EMA"):
        if len(args) not in (1, 2) or any(kind != "number" for kind in kinds):
            raise FormulaError(
                f"{name} expects (n) or (series, n)", node.position)
        _check_period(args[-1])
        return "number"
    if name in ("HHV", "LLV"):
        if len(args) != 2 or kinds != ["number", "number"]:
            raise FormulaError(f"{name} expects two numeric arguments", node.position)
        _check_period(args[1])
        return "number"
    if name == "RSI":
        if len(args) not in (1, 2) or any(kind != "number" for kind in kinds):
            raise FormulaError("RSI expects (n) or (series, n)", node.position)
        _check_period(args[-1])
        return "number"
    if name in ("ATR", "ADR", "ZVR", "CMF", "MINV", "MAXV", "AVGV", "AVGC"):
        if len(args) != 1 or kinds != ["number"]:
            raise FormulaError(f"{name} expects one numeric argument", node.position)
        _check_period(args[0])
        return "number"
    if name == "HMA":
        if len(args) != 2 or kinds != ["number", "number"]:
            raise FormulaError("HMA expects (series, n)", node.position)
        _check_period(args[1])
        return "number"
    if name == "ABS":
        if len(args) != 1 or kinds != ["number"]:
            raise FormulaError("ABS expects one numeric argument", node.position)
        return "number"
    if name in ("MAX", "MIN"):
        if len(args) != 2 or kinds != ["number", "number"]:
            raise FormulaError(f"{name} expects two numeric arguments", node.position)
        return "number"
    if name in ("CROSSOVER", "CROSSUNDER"):
        if len(args) != 2 or kinds != ["number", "number"]:
            raise FormulaError(f"{name} expects two numeric arguments", node.position)
        return "bool"
    if name in ("CROSSES_UP", "CROSSES_DOWN"):
        if len(args) not in (1, 2) or any(kind != "number" for kind in kinds):
            raise FormulaError(
                f"{name} expects (series) or (a, b)", node.position)
        return "bool"
    if name in ("BETWEEN", "OUTSIDE"):
        if len(args) != 3 or kinds != ["number", "number", "number"]:
            raise FormulaError(
                f"{name} expects (value, low, high)", node.position)
        return "bool"
    if name == "COUNT":
        if len(args) != 2 or kinds != ["bool", "number"]:
            raise FormulaError("COUNT expects a condition and a numeric period", node.position)
        _check_period(args[1])
        return "number"
    if name == "CONSECUTIVE":
        if len(args) != 2 or kinds != ["bool", "number"]:
            raise FormulaError(
                "CONSECUTIVE expects a condition and a numeric period", node.position)
        _check_period(args[1])
        return "bool"
    if name == "WITHIN":
        if len(args) != 2 or kinds != ["bool", "number"]:
            raise FormulaError(
                "WITHIN expects a condition and a numeric period", node.position)
        _check_period(args[1])
        return "bool"
    if name == "WEIGHTED_COUNT":
        if len(args) != 3 or kinds != ["bool", "number", "number"]:
            raise FormulaError(
                "WEIGHTED_COUNT expects (condition, lookback, halfLife)",
                node.position)
        _check_period(args[1])
        _check_positive(args[2])
        return "number"
    if name == "ROC":
        if len(args) != 1 or kinds != ["number"]:
            raise FormulaError("ROC expects a numeric period", node.position)
        _check_period(args[0])
        return "number"
    if name == "IF":
        if len(args) != 3 or kinds[0] != "bool" or kinds[1] != kinds[2]:
            raise FormulaError("IF expects (condition, numeric, numeric)", node.position)
        return kinds[1]
    raise FormulaError(f"unknown function {name}", node.position)


def _infer(node) -> str:
    if isinstance(node, NumberNode):
        return "number"
    if isinstance(node, VariableNode):
        try:
            return _variable_kind(node.name)
        except FormulaError as exc:
            raise FormulaError(exc.message, node.position) from None
    if isinstance(node, OffsetNode):
        _infer(node.node)
        if node.bars < 0:
            raise FormulaError("bar offset must be >= 0", node.position)
        return _infer(node.node)
    if isinstance(node, UnaryNode):
        if _infer(node.node) != "number":
            raise FormulaError("unary operator needs a number", node.position)
        return "number"
    if isinstance(node, BinaryNode):
        if _infer(node.left) != "number" or _infer(node.right) != "number":
            raise FormulaError("arithmetic needs numeric operands", node.position)
        return "number"
    if isinstance(node, CompareNode):
        if _infer(node.left) != "number" or _infer(node.right) != "number":
            raise FormulaError("comparison needs numeric operands", node.position)
        return "bool"
    if isinstance(node, BoolNode):
        if _infer(node.left) != "bool" or _infer(node.right) != "bool":
            raise FormulaError("AND/OR need boolean operands", node.position)
        return "bool"
    if isinstance(node, NotNode):
        if _infer(node.node) != "bool":
            raise FormulaError("NOT needs a boolean operand", node.position)
        return "bool"
    if isinstance(node, CallNode):
        return _check_call(node)
    raise FormulaError("invalid expression", 0)


def compile_formula(text: str) -> CompiledFormula:
    text = str(text or "").strip()
    if len(text) > MAX_LENGTH:
        raise FormulaError(f"formula is longer than {MAX_LENGTH} characters", 0)
    parser = _Parser(text)
    ast = parser.parse()
    kind = _infer(ast)
    if kind not in ("bool", "number"):
        raise FormulaError("formula must produce true/false or a number", 0)
    return CompiledFormula(text, ast, kind)


def validate(text: str) -> str:
    return compile_formula(text).kind


def _literal_period(node) -> int | None:
    sign = 1
    while isinstance(node, UnaryNode):
        if node.op == "-":
            sign *= -1
        node = node.node
    if not isinstance(node, NumberNode):
        return None
    value = sign * node.value
    if not float(value).is_integer() or not 1 <= value <= MAX_PERIOD:
        return None
    return int(value)


def _required_bars(node, *, weekly: bool = False) -> int | None:
    """Trailing bars needed for the latest value, or None if unbounded.

    Recursive indicators (EMA/RSI/ATR) and Whale depend on the full history.
    Windowed indicators and offsets can be evaluated exactly from a tail.
    """
    if isinstance(node, NumberNode):
        return 0
    if isinstance(node, VariableNode):
        name = node.name
        if name in _DSS_BOOL_VARS:
            return None
        if name in ("DSS", "DSS_TRIGGER"):
            return None
        if name in ("STOCH_K", "STOCH_D"):
            return 18
        if name.startswith("W") and len(name) > 1:
            return _required_bars(VariableNode(name[1:], node.position), weekly=True)
        if name in _HISTORICAL_VARS:
            # Recursive Wilder OBV/RSI/ATR series need the full available
            # history for the same warm-up as the snapshot calculation.
            return None
        if name in _PRICE_VARS or name in _ROW_VARS:
            return 1
        if name == "ROC1":
            return 2
        if name == "TR":
            return 2
        match = _PRICE_OFFSET_RE.match(name)
        if match:
            return 1 + int(match.group(2))
        match = _TR_OFFSET_RE.match(name)
        if match:
            return 2 + int(match.group(1))
        match = _INDICATOR_RE.match(name)
        if match:
            kind, period = match.group(1), int(match.group(2))
            if kind in ("EMA", "RSI", "ATR"):
                return None
            return period + 1 if kind == "ZVR" else period
        return None
    if isinstance(node, OffsetNode):
        required = _required_bars(node.node, weekly=weekly)
        return None if required is None else required + node.bars
    if isinstance(node, UnaryNode):
        return _required_bars(node.node, weekly=weekly)
    if isinstance(node, (BinaryNode, CompareNode, BoolNode)):
        left = _required_bars(node.left, weekly=weekly)
        right = _required_bars(node.right, weekly=weekly)
        if left is None or right is None:
            return None
        return max(left, right)
    if isinstance(node, NotNode):
        return _required_bars(node.node, weekly=weekly)
    if isinstance(node, CallNode):
        name = node.name
        if name in ("EMA", "RSI", "ATR"):
            return None
        if name == "SMA" and len(node.args) == 1:
            period = _literal_period(node.args[0])
            return None if period is None else period
        if name == "ADR":
            return _literal_period(node.args[0])
        if name in ("SMA", "HMA", "HHV", "LLV"):
            series = _required_bars(node.args[0], weekly=weekly)
            period = _literal_period(node.args[1])
            if series is None or period is None:
                return None
            return series + period - 1
        if name in ("CMF",):
            return _literal_period(node.args[0])
        if name == "ZVR":
            period = _literal_period(node.args[0])
            return None if period is None else period + 1
        if name in ("MINV", "MAXV", "AVGV", "AVGC"):
            return _literal_period(node.args[0])
        if name in ("ABS",):
            return _required_bars(node.args[0], weekly=weekly)
        if name in ("MAX", "MIN"):
            left = _required_bars(node.args[0], weekly=weekly)
            right = _required_bars(node.args[1], weekly=weekly)
            if left is None or right is None:
                return None
            return max(left, right)
        if name in ("CROSSOVER", "CROSSUNDER"):
            left = _required_bars(node.args[0], weekly=weekly)
            right = _required_bars(node.args[1], weekly=weekly)
            if left is None or right is None:
                return None
            return max(left, right) + 1
        if name in ("CROSSES_UP", "CROSSES_DOWN"):
            if len(node.args) == 1:
                right = _required_bars(node.args[0], weekly=weekly)
                return None if right is None else max(1, right) + 1
            left = _required_bars(node.args[0], weekly=weekly)
            right = _required_bars(node.args[1], weekly=weekly)
            if left is None or right is None:
                return None
            return max(left, right) + 1
        if name in ("BETWEEN", "OUTSIDE"):
            requirements = [_required_bars(arg, weekly=weekly) for arg in node.args]
            return None if None in requirements else max(requirements)
        if name in ("COUNT", "CONSECUTIVE", "WITHIN"):
            condition = _required_bars(node.args[0], weekly=weekly)
            period = _literal_period(node.args[1])
            if condition is None or period is None:
                return None
            return condition + period - 1
        if name == "WEIGHTED_COUNT":
            condition = _required_bars(node.args[0], weekly=weekly)
            lookback = _literal_period(node.args[1])
            if condition is None or lookback is None:
                return None
            return condition + lookback - 1
        if name == "ROC":
            period = _literal_period(node.args[0])
            return None if period is None else period + 1
        if name == "IF":
            requirements = [_required_bars(arg, weekly=weekly) for arg in node.args]
            return None if None in requirements else max(requirements)
        return None
    return None


def required_history(compiled: CompiledFormula) -> int | None:
    """Minimum trailing bars for an exact latest value; None means all bars."""
    required = _required_bars(compiled.ast)
    return None if required is None else max(1, required)


def _uses_weekly(node) -> bool:
    if isinstance(node, VariableNode):
        return node.name.startswith("W")
    if isinstance(node, OffsetNode):
        return _uses_weekly(node.node)
    if isinstance(node, UnaryNode):
        return _uses_weekly(node.node)
    if isinstance(node, (BinaryNode, CompareNode, BoolNode)):
        return _uses_weekly(node.left) or _uses_weekly(node.right)
    if isinstance(node, NotNode):
        return _uses_weekly(node.node)
    if isinstance(node, CallNode):
        return any(_uses_weekly(arg) for arg in node.args)
    return False


def requires_weekly(compiled: CompiledFormula) -> bool:
    """Whether a formula reads the weekly series."""
    return _uses_weekly(compiled.ast)


def meta() -> dict:
    return {
        "maxLength": MAX_LENGTH,
        "variables": VARIABLES,
        "functions": FUNCTIONS,
        "examples": EXAMPLES,
    }


# ---------------------------------------------------------------- evaluation

def _shift(values: list, bars: int) -> list:
    if bars <= 0:
        return list(values)
    return [None] * bars + list(values[:max(0, len(values) - bars)])


def _bar_date(bar) -> str:
    if isinstance(bar, dict):
        return str(bar.get("d") or "")
    if isinstance(bar, (list, tuple)) and bar:
        return str(bar[0])
    return ""


def _align_weekly(values: list, ctx: _Context) -> list:
    """Map a weekly series onto the daily context by date (forward fill)."""
    if ctx.weekly is None:
        return [None] * ctx.length
    weekly_dates = [_bar_date(bar) for bar in ctx.weekly.bars]
    out: list = [None] * ctx.length
    index = -1
    for i, bar in enumerate(ctx.bars):
        date = _bar_date(bar)
        while index + 1 < len(weekly_dates) and weekly_dates[index + 1] <= date:
            index += 1
        if index >= 0 and index < len(values):
            out[i] = values[index]
    return out


def _price_series(bars: list, index: int) -> list[float | None]:
    out: list[float | None] = []
    for bar in bars:
        try:
            value = bar[index] if not isinstance(bar, dict) else None
        except (IndexError, TypeError):
            value = None
        out.append(float(value) if isinstance(value, (int, float)) else None)
    return out


def _dict_series(bars: list, key: str) -> list[float | None]:
    out: list[float | None] = []
    for bar in bars:
        value = bar.get(key) if isinstance(bar, dict) else None
        out.append(float(value) if isinstance(value, (int, float)) else None)
    return out


def _bar_column(bars: list, key: str, index: int) -> list[float | None]:
    out: list[float | None] = []
    for bar in bars:
        value = bar.get(key) if isinstance(bar, dict) else (
            bar[index] if isinstance(bar, (list, tuple)) and len(bar) > index else None)
        out.append(float(value) if isinstance(value, (int, float)) else None)
    return out


def _sma(values: list[float | None], period: int) -> list[float | None]:
    out: list[float | None] = [None] * len(values)
    if period <= 0:
        return out
    for i in range(period - 1, len(values)):
        window = values[i - period + 1:i + 1]
        if any(value is None for value in window):
            continue
        out[i] = sum(value for value in window if value is not None) / period
    return out


def _ema(values: list[float | None], period: int) -> list[float | None]:
    out: list[float | None] = [None] * len(values)
    if period <= 0 or len(values) < period:
        return out
    seed = [value for value in values[:period] if value is not None]
    if len(seed) != period:
        return out
    previous = sum(seed) / period
    out[period - 1] = previous
    k = 2 / (period + 1)
    for i in range(period, len(values)):
        value = values[i]
        if value is None:
            out[i] = None
        else:
            previous = value * k + previous * (1 - k)
            out[i] = previous
    return out


def _wma(values: list[float | None], period: int) -> list[float | None]:
    out: list[float | None] = [None] * len(values)
    if period <= 0:
        return out
    denominator = period * (period + 1) / 2
    for i in range(period - 1, len(values)):
        window = values[i - period + 1:i + 1]
        if any(value is None for value in window):
            continue
        out[i] = sum(value * (j + 1)
                     for j, value in enumerate(window) if value is not None) / denominator
    return out


def _hma(values: list[float | None], period: int) -> list[float | None]:
    half = max(1, period // 2)
    root = max(1, int(period ** 0.5))
    short = _wma(values, half)
    long = _wma(values, period)
    mixed = [
        None if short[i] is None or long[i] is None
        else 2 * short[i] - long[i]
        for i in range(len(values))
    ]
    return _wma(mixed, root)


def _zvr(volumes: list[float | None], lookback: int) -> list[float | None]:
    out: list[float | None] = [None] * len(volumes)
    for i in range(lookback, len(volumes)):
        current = volumes[i]
        window = volumes[i - lookback:i]
        if current is None or any(value is None for value in window):
            continue
        average = sum(value for value in window if value is not None) / lookback
        out[i] = (current / average) * 100 if average > 0 else None
    return out


def _cmf(bars: list, period: int) -> list[float | None]:
    highs = _bar_column(bars, "h", 2)
    lows = _bar_column(bars, "l", 3)
    closes = _bar_column(bars, "c", 4)
    volumes = _bar_column(bars, "v", 6)
    out: list[float | None] = [None] * len(bars)
    flow_sum = 0.0
    volume_sum = 0.0
    for i in range(len(bars)):
        high, low, close, volume = highs[i], lows[i], closes[i], volumes[i]
        if high is None or low is None or close is None or volume is None:
            continue
        span = high - low
        multiplier = 0.0 if span == 0 else ((close - low) - (high - close)) / span
        flow_sum += multiplier * volume
        volume_sum += volume
        if i >= period:
            old_high, old_low = highs[i - period], lows[i - period]
            old_close, old_volume = closes[i - period], volumes[i - period]
            if old_high is not None and old_low is not None \
                    and old_close is not None and old_volume is not None:
                old_span = old_high - old_low
                old_multiplier = 0.0 if old_span == 0 else (
                    (old_close - old_low) - (old_high - old_close)) / old_span
                flow_sum -= old_multiplier * old_volume
                volume_sum -= old_volume
        if i >= period - 1:
            out[i] = flow_sum / volume_sum if volume_sum > 0 else None
    return out


def _adr(highs: list[float | None], lows: list[float | None],
         period: int) -> list[float | None]:
    """Average daily percentage range; a full valid window is required."""
    ranges = [
        100 * (high - low) / low
        if high is not None and low is not None and isfinite(high) and isfinite(low)
        and low > 0 and high >= low
        else None
        for high, low in zip(highs, lows)
    ]
    return _sma(ranges, period)


def _ema_nullable(values: list[float | None],
                  period: int) -> list[float | None]:
    """Null-aware EMA: seeds on the first `period` values, carries gaps."""
    out: list[float | None] = [None] * len(values)
    if period <= 0:
        return out
    k = 2 / (period + 1)
    previous: float | None = None
    seed_sum = 0.0
    seed_count = 0
    for i, value in enumerate(values):
        if previous is None:
            if value is None:
                continue
            seed_sum += value
            seed_count += 1
            if seed_count == period:
                previous = seed_sum / period
                out[i] = previous
            continue
        if value is None:
            out[i] = previous
            continue
        previous = value * k + previous * (1 - k)
        out[i] = previous
    return out


def _stochastic(source: list[float | None],
                highs: list[float | None],
                lows: list[float | None],
                length: int) -> list[float | None]:
    """Stochastic %K over a window, clamped to 0-100."""
    out: list[float | None] = [None] * len(source)
    if length <= 0:
        return out
    for i in range(length - 1, len(source)):
        value = source[i]
        if value is None:
            continue
        highest = float("-inf")
        lowest = float("inf")
        valid = True
        for j in range(i - length + 1, i + 1):
            high = highs[j] if j < len(highs) else None
            low = lows[j] if j < len(lows) else None
            if high is None or low is None:
                valid = False
                break
            highest = max(highest, high)
            lowest = min(lowest, low)
        if not valid:
            continue
        span = highest - lowest
        if span <= 0:
            continue
        out[i] = max(0.0, min(100.0, 100 * (value - lowest) / span))
    return out


def _dss_pair(bars: list, pds: int = 10, ema_length: int = 9,
              trigger_length: int = 5) -> tuple[list, list]:
    """DSS Bressert value and trigger on daily bars (10/9/5 defaults)."""
    closes = _bar_column(bars, "c", 4)
    highs = _bar_column(bars, "h", 2)
    lows = _bar_column(bars, "l", 3)
    pre = _ema_nullable(
        _stochastic(closes, highs, lows, pds), ema_length)
    smooth = _ema_nullable(
        _stochastic(pre, pre, pre, pds), ema_length)
    return smooth, _ema_nullable(smooth, trigger_length)


def _stoch_pair(bars: list, k_period: int = 14, k_smooth: int = 3,
                d_smooth: int = 3) -> tuple[list, list]:
    """Stochastic oscillator %K and %D (14/3/3 defaults)."""
    closes = _bar_column(bars, "c", 4)
    highs = _bar_column(bars, "h", 2)
    lows = _bar_column(bars, "l", 3)
    k = _sma(_stochastic(closes, highs, lows, k_period), k_smooth)
    return k, _sma(k, d_smooth)


def _dss_bool_series(name: str, smooth: list, trigger: list) -> list[bool | None]:
    """Boolean DSS flags, matching the screener alert semantics."""
    out: list[bool | None] = [None] * len(smooth)
    if name == "DSS_OVERBOUGHT":
        return [None if value is None else value > 80 for value in smooth]
    if name == "DSS_OVERSOLD":
        return [None if value is None else value < 20 for value in smooth]
    for i in range(1, len(smooth)):
        previous, current = smooth[i - 1], smooth[i]
        previous_trigger, current_trigger = trigger[i - 1], trigger[i]
        if None in (previous, current, previous_trigger, current_trigger):
            out[i] = False
        elif name == "DSS_BULL":
            out[i] = previous <= previous_trigger and current > current_trigger
        else:
            out[i] = previous >= previous_trigger and current < current_trigger
    return out


def _ttm_spec() -> dict:
    return {
        "length": 20,
        "bbMultiplier": 2,
        "kcHigh": 1,
        "kcMid": 1.5,
        "kcLow": 2,
        "atrLength": 14,
        "minPivotSeparation": 3,
        "maxPivotSeparation": 60,
        "minDivergencePct": 5,
        "momentumLookback": 35,
        "strengthLookback": 100,
        "redStopTolerance": 0.01,
    }


def _rma_nullable(values: list[float | None], period: int) -> list[float | None]:
    """Wilder smoothing seeded with the first full window (TS parity)."""
    out: list[float | None] = [None] * len(values)
    if period <= 0:
        return out
    total = 0.0
    count = 0
    previous: float | None = None
    for index, value in enumerate(values):
        if value is None:
            total = 0.0
            count = 0
            previous = None
            continue
        if previous is None:
            total += value
            count += 1
            if count == period:
                previous = total / period
                out[index] = previous
            continue
        previous = (previous * (period - 1) + value) / period
        out[index] = previous
    return out


def _linreg(values: list[float | None],
            length: int) -> list[float | None]:
    out: list[float | None] = [None] * len(values)
    total = len(values)
    if length <= 0:
        return out
    sx = length * (length - 1) / 2
    sxx = length * (length - 1) * (2 * length - 1) / 6
    denominator = length * sxx - sx * sx
    prefix = [0.0] * (total + 1)
    prefix_index = [0.0] * (total + 1)
    prefix_count = [0] * (total + 1)
    for index, value in enumerate(values):
        present = 0 if value is None else 1
        prefix[index + 1] = prefix[index] + (value or 0.0)
        prefix_index[index + 1] = prefix_index[index] + (
            0.0 if value is None else index * value)
        prefix_count[index + 1] = prefix_count[index] + present
    for index in range(length - 1, total):
        start = index - length + 1
        if prefix_count[index + 1] - prefix_count[start] != length:
            continue
        sy = prefix[index + 1] - prefix[start]
        weighted = prefix_index[index + 1] - prefix_index[start]
        sxy = weighted - start * sy
        slope = 0.0 if length == 1 else (
            length * sxy - sx * sy) / denominator
        out[index] = sy / length + slope * (length - 1) / 2
    return out


def _rolling_max(values: list[float | None],
                 period: int) -> list[float | None]:
    out: list[float | None] = [None] * len(values)
    if period <= 0:
        return out
    window: deque[int] = deque()
    for index, value in enumerate(values):
        while window and window[0] <= index - period:
            window.popleft()
        if value is not None:
            while window and (values[window[-1]] or 0.0) <= value:
                window.pop()
            window.append(index)
        if window:
            out[index] = values[window[0]]
    return out


def _rolling_min(values: list[float | None],
                 period: int) -> list[float | None]:
    out: list[float | None] = [None] * len(values)
    if period <= 0:
        return out
    window: deque[int] = deque()
    for index, value in enumerate(values):
        while window and window[0] <= index - period:
            window.popleft()
        if value is not None:
            while window and (values[window[-1]] or 0.0) >= value:
                window.pop()
            window.append(index)
        if window:
            out[index] = values[window[0]]
    return out


def _extrema(values: list[float | None], start: int,
             end: int) -> tuple[float, float]:
    high = float("-inf")
    low = float("inf")
    for index in range(max(0, start), min(end, len(values) - 1) + 1):
        value = values[index]
        if value is None:
            continue
        high = max(high, value)
        low = min(low, value)
    return high, low


def _ttm_series(bars: list) -> dict[str, list]:
    """TTM squeeze lifecycle series (port of industries/src/shared/ttm-squeeze.ts)."""
    spec = _ttm_spec()
    closes = _bar_column(bars, "c", 4)
    highs = _bar_column(bars, "h", 2)
    lows = _bar_column(bars, "l", 3)
    count = len(closes)
    keys = [
        "squeeze", "momentum", "rawMomentum", "atrMomentum", "strength",
        "pattern", "startedBarsAgo", "firedBarsAgo",
        "started", "fired", "active", "aClass", "aClassStart",
        "bullishDivergence", "bearishDivergence",
        "bullishMomentumThenSqueeze", "bearishMomentumThenSqueeze",
        "bullishMomentumSqueezeFired", "bearishMomentumSqueezeFired",
        "redToYellow", "redStoppedExpanding",
    ]
    if count == 0:
        return {key: [] for key in keys}
    if any(value is None for value in closes + highs + lows):
        return {key: [None] * count for key in keys}

    length = int(spec["length"])
    prefix = [0.0] * (count + 1)
    prefix_sq = [0.0] * (count + 1)
    for index, close in enumerate(closes):
        prefix[index + 1] = prefix[index] + close
        prefix_sq[index + 1] = prefix_sq[index] + close * close
    basis: list[float | None] = [None] * count
    for index in range(length - 1, count):
        basis[index] = (
            prefix[index + 1] - prefix[index + 1 - length]) / length
    # TS trueRange leaves index 0 null; TTM then uses high-low for the ATR seed.
    tr = [None] * count
    for index in range(1, count):
        previous = closes[index - 1]
        tr[index] = max(
            highs[index] - lows[index],
            abs(highs[index] - previous),
            abs(lows[index] - previous),
        )
    tr_sum = [0.0] * (count + 1)
    tr_count = [0] * (count + 1)
    for index, value in enumerate(tr):
        tr_sum[index + 1] = tr_sum[index] + (value or 0.0)
        tr_count[index + 1] = tr_count[index] + (
            0 if value is None else 1)
    kc_range: list[float | None] = [None] * count
    for index in range(length - 1, count):
        start = index + 1 - length
        if tr_count[index + 1] - tr_count[start] == length:
            kc_range[index] = (
                tr_sum[index + 1] - tr_sum[start]) / length
    atr_tr = list(tr)
    atr_tr[0] = highs[0] - lows[0]
    atr = _rma_nullable(atr_tr, int(spec["atrLength"]))

    rolling_high = _rolling_max(highs, length)
    rolling_low = _rolling_min(lows, length)
    source: list[float | None] = [None] * count
    for index in range(count):
        if basis[index] is None:
            continue
        high = rolling_high[index]
        low = rolling_low[index]
        if high is None or low is None:
            continue
        source[index] = closes[index] - (
            (high + low) / 2 + basis[index]) / 2
    raw = _linreg(source, length)
    momentum: list[float | None] = [None] * count
    for index in range(count):
        value = raw[index]
        if value is not None and atr[index] is not None and atr[index] > 0:
            momentum[index] = value / atr[index]
    abs_momentum = [
        None if value is None else abs(value) for value in momentum
    ]
    rolling_abs_max = _rolling_max(
        abs_momentum, int(spec["strengthLookback"]))

    out: list[dict] = []
    positive_peak: float | None = None
    positive_bar = 0
    previous_positive: float | None = None
    previous_positive_bar = 0
    negative_trough: float | None = None
    negative_bar = 0
    previous_negative: float | None = None
    previous_negative_bar = 0
    bear_reported = False
    bull_reported = False
    bias = 0
    a_class_peak: float | None = None
    a_class_latched = False
    started_at: int | None = None
    fired_at: int | None = None
    for index in range(count):
        mom = momentum[index]
        prev = momentum[index - 1] if index else None
        previous = out[index - 1] if index else None
        squeeze: int | None = None
        if basis[index] is not None and kc_range[index] is not None:
            window_sum = prefix[index + 1] - prefix[index + 1 - length]
            window_sq = (
                prefix_sq[index + 1] - prefix_sq[index + 1 - length])
            mean = basis[index]
            variance = (
                window_sq - 2 * mean * window_sum + length * mean * mean)
            deviation = spec["bbMultiplier"] * math.sqrt(
                max(variance, 0.0) / length)
            range_value = kc_range[index]
            squeeze = (3 if deviation <= range_value * spec["kcHigh"]
                       else 2 if deviation <= range_value * spec["kcMid"]
                       else 1 if deviation <= range_value * spec["kcLow"]
                       else 0)
        started = (squeeze is not None and squeeze > 0
                   and previous is not None and previous["squeeze"] == 0)
        fired = (squeeze == 0 and previous is not None
                 and previous["squeeze"] is not None
                 and previous["squeeze"] > 0)
        if started:
            started_at = index
        if fired:
            fired_at = index
        active = squeeze is not None and (
            squeeze > 0 or (fired_at is not None and index - fired_at < 2))
        bearish_divergence = False
        bullish_divergence = False
        if mom is not None and mom > 0:
            if positive_peak is None or mom > positive_peak:
                positive_peak = mom
                positive_bar = index
            spacing = positive_bar - previous_positive_bar
            bearish_divergence = (
                prev is not None and mom < prev and not bear_reported
                and previous_positive is not None and previous_positive != 0
                and spec["minPivotSeparation"] <= spacing
                <= spec["maxPivotSeparation"]
                and (previous_positive - positive_peak)
                / abs(previous_positive) * 100 >= spec["minDivergencePct"])
            if bearish_divergence:
                bear_reported = True
        elif prev is not None and prev > 0:
            previous_positive = positive_peak
            previous_positive_bar = positive_bar
            positive_peak = None
            bear_reported = False
        if mom is not None and mom < 0:
            if negative_trough is None or mom < negative_trough:
                negative_trough = mom
                negative_bar = index
            spacing = negative_bar - previous_negative_bar
            bullish_divergence = (
                prev is not None and mom > prev and not bull_reported
                and previous_negative is not None and previous_negative != 0
                and spec["minPivotSeparation"] <= spacing
                <= spec["maxPivotSeparation"]
                and (negative_trough - previous_negative)
                / abs(previous_negative) * 100 >= spec["minDivergencePct"])
            if bullish_divergence:
                bull_reported = True
        elif prev is not None and prev < 0:
            previous_negative = negative_trough
            previous_negative_bar = negative_bar
            negative_trough = None
            bull_reported = False
        previous_bias = bias
        if started:
            positive, negative = _extrema(
                momentum, index - spec["momentumLookback"], index - 1)
            atr_peak, _ = _extrema(
                momentum, index - spec["momentumLookback"], index - 1)
            bias = (1 if positive > 0 and positive >= abs(negative)
                    and atr_peak >= 0.7
                    else -1 if negative < 0 and abs(negative) > positive
                    else 0)
        elif squeeze == 0:
            bias = 0
        atr_momentum = momentum[index]
        if atr_momentum is not None and atr_momentum > 0:
            a_class_peak = (
                atr_momentum if a_class_peak is None
                else max(a_class_peak, atr_momentum))
        else:
            a_class_peak = None
        a_class_start = (started and atr_momentum is not None
                         and atr_momentum > 0 and a_class_peak is not None
                         and a_class_peak >= 0.9)
        if started:
            a_class_latched = a_class_start
        elif squeeze == 0:
            a_class_latched = False
        compressing = squeeze is not None and squeeze > 0
        bullish_momentum_then_squeeze = compressing and bias == 1
        bearish_momentum_then_squeeze = compressing and bias == -1
        abs_max = rolling_abs_max[index]
        strength = (
            None if mom is None
            else 0.0 if abs_max is None or abs_max == 0
            else math.copysign(min(abs(mom) / abs_max * 100, 100), mom))
        red = mom is not None and mom < 0 and mom < (prev or 0)
        prev_red = (
            prev is not None and prev < 0
            and prev < (momentum[index - 2] or 0 if index > 1 else 0))
        out.append({
            "squeeze": squeeze,
            "momentum": mom,
            "rawMomentum": raw[index],
            "atrMomentum": atr_momentum,
            "strength": strength,
            "started": started,
            "fired": fired,
            "active": active,
            "startedBarsAgo": (
                None if started_at is None else index - started_at),
            "firedBarsAgo": (
                None if fired_at is None else index - fired_at),
            "bearishDivergence": bearish_divergence,
            "bullishDivergence": bullish_divergence,
            "bullishMomentumThenSqueeze": bullish_momentum_then_squeeze,
            "bearishMomentumThenSqueeze": bearish_momentum_then_squeeze,
            "bullishMomentumSqueezeFired": fired and previous_bias == 1,
            "bearishMomentumSqueezeFired": fired and previous_bias == -1,
            "aClassStart": a_class_start,
            "aClass": compressing and a_class_latched,
            "redToYellow": (
                mom is not None and mom < 0 and mom >= (prev or 0)
                and prev_red),
            "redStoppedExpanding": (
                red and prev_red
                and abs(mom - (prev or 0)) <= spec["redStopTolerance"]),
            "pattern": (1 if bearish_divergence
                        else 3 if bullish_divergence
                        else 2 if bearish_momentum_then_squeeze
                        else 4 if bullish_momentum_then_squeeze else 0),
        })
    return {
        key: [state[key] for state in out] for key in keys
    }


def _wilder(values: list[float | None], period: int) -> list[float | None]:
    out: list[float | None] = [None] * len(values)
    if period <= 0 or len(values) <= period:
        return out
    seed = values[1:period + 1]
    if any(value is None for value in seed):
        return out
    previous = sum(value for value in seed if value is not None) / period
    out[period] = previous
    for i in range(period + 1, len(values)):
        value = values[i]
        if value is None:
            out[i] = None
        else:
            previous = (previous * (period - 1) + value) / period
            out[i] = previous
    return out


def _roc(values: list[float | None], period: int) -> list[float | None]:
    out: list[float | None] = [None] * len(values)
    if period <= 0:
        return out
    for i in range(period, len(values)):
        current = values[i]
        previous = values[i - period]
        if current is None or previous is None or previous == 0:
            continue
        out[i] = ((current - previous) / previous) * 100
    return out


def _wilder_from_first(
    values: list[float | None],
    period: int,
) -> list[float | None]:
    """Wilder smoothing seeded from the first non-null run."""
    out: list[float | None] = [None] * len(values)
    if period <= 0:
        return out
    total = 0.0
    count = 0
    previous: float | None = None
    for i, value in enumerate(values):
        if value is None:
            total = 0.0
            count = 0
            previous = None
            continue
        if previous is None:
            total += value
            count += 1
            if count == period:
                previous = total / period
                out[i] = previous
        else:
            previous = (previous * (period - 1) + value) / period
            out[i] = previous
    return out


def _rsi(values: list[float | None], period: int) -> list[float | None]:
    gains: list[float | None] = [None] * len(values)
    losses: list[float | None] = [None] * len(values)
    for i in range(1, len(values)):
        previous = values[i - 1]
        current = values[i]
        if previous is None or current is None:
            continue
        change = current - previous
        gains[i] = max(0.0, change)
        losses[i] = max(0.0, -change)
    avg_gain = _wilder_from_first(gains, period)
    avg_loss = _wilder_from_first(losses, period)
    out: list[float | None] = [None] * len(values)
    for i in range(len(values)):
        gain = avg_gain[i]
        loss = avg_loss[i]
        if gain is None or loss is None:
            continue
        if gain == 0 and loss == 0:
            out[i] = 50.0
        elif loss == 0:
            out[i] = 100.0
        else:
            out[i] = 100 - (100 / (1 + gain / loss))
    return out


def _true_range(bars: list) -> list[float | None]:
    highs = _bar_column(bars, "h", 2)
    lows = _bar_column(bars, "l", 3)
    closes = _bar_column(bars, "c", 4)
    out: list[float | None] = [None] * len(bars)
    for i in range(len(bars)):
        high = highs[i]
        low = lows[i]
        if high is None or low is None:
            continue
        previous = closes[i - 1] if i > 0 else None
        if previous is None:
            out[i] = high - low
        else:
            out[i] = max(high - low, abs(high - previous), abs(low - previous))
    return out


def _atr(bars: list, period: int) -> list[float | None]:
    return _wilder(_true_range(bars), period)


def _rolling_extreme(
    values: list[float | None],
    period: int,
    kind: str,
) -> list[float | None]:
    """Pine ta.highest/ta.lowest: null until a full window is available."""
    out: list[float | None] = [None] * len(values)
    size = max(1, int(period))
    for index in range(size - 1, len(values)):
        window = values[index - size + 1:index + 1]
        if any(value is None for value in window):
            continue
        out[index] = (max(window) if kind == "high" else min(window))  # type: ignore[arg-type]
    return out


def _cam_trail(
    source: list[float | None],
    atr: list[float | None],
    multiplier: float,
) -> list[float | None]:
    out: list[float | None] = [None] * len(source)
    for index in range(len(source)):
        close = source[index]
        atr_value = atr[index]
        if close is None or atr_value is None:
            continue
        previous = out[index - 1] if index > 0 else None
        previous = previous if previous is not None else 0.0
        previous_close = source[index - 1] if index > 0 else None
        stop = multiplier * atr_value
        next_value = close - stop if close > previous else close + stop
        continuation = (
            min(previous, close + stop)
            if close < previous
            and previous_close is not None and previous_close < previous
            else next_value
        )
        out[index] = (
            max(previous, close - stop)
            if close > previous
            and previous_close is not None and previous_close > previous
            else continuation
        )
    return out


def _cam_cross(
    left: list[float | None],
    right: list[float | None],
    direction: str,
) -> list[bool | None]:
    out: list[bool | None] = [None] * len(left)
    for index in range(len(left)):
        if index == 0:
            out[index] = False
            continue
        a0, b0 = left[index - 1], right[index - 1]
        a1, b1 = left[index], right[index]
        if a0 is None or b0 is None or a1 is None or b1 is None:
            out[index] = False
        elif direction == "over":
            out[index] = a0 <= b0 and a1 > b1
        else:
            out[index] = a0 >= b0 and a1 < b1
    return out


def _cam_sticky(
    buy: list[bool | None],
    sell: list[bool | None],
) -> tuple[list[bool], list[bool]]:
    sticky_buy = [False] * len(buy)
    sticky_sell = [False] * len(sell)
    buy_state = False
    sell_state = False
    for index in range(len(buy)):
        if buy[index]:
            buy_state = True
            sell_state = False
        elif sell[index]:
            buy_state = False
            sell_state = True
        sticky_buy[index] = buy_state
        sticky_sell[index] = sell_state
    return sticky_buy, sticky_sell


def _cam_bars_since(events: list[bool | None]) -> list[float | None]:
    out: list[float | None] = [None] * len(events)
    since: float | None = None
    for index, event in enumerate(events):
        if event:
            since = 0.0
        elif since is not None:
            since += 1.0
        out[index] = since
    return out


def _cammotrader_series(
    bars: list,
    options: dict | None = None,
) -> dict[str, list]:
    spec = {**_CAMMOTRADER_DEFAULTS, **(options or {})}
    closes = _bar_column(bars, "c", 4)
    highs = _bar_column(bars, "h", 2)
    lows = _bar_column(bars, "l", 3)
    true_range = _true_range(bars)
    atr = _wilder_from_first(true_range, max(1, int(spec["atrLength"])))
    low = _rolling_extreme(lows, max(1, int(spec["lookback"])), "low")
    high = _rolling_extreme(highs, max(1, int(spec["lookback"])), "high")
    green_level = [
        None if low[index] is None or atr[index] is None
        else low[index] + spec["atrMultiplier"] * atr[index]
        for index in range(len(bars))
    ]
    red_level = [
        None if high[index] is None or atr[index] is None
        else high[index] - spec["atrMultiplier"] * atr[index]
        for index in range(len(bars))
    ]
    green: list[bool] = []
    red: list[bool] = []
    yellow: list[bool] = []
    for index, close in enumerate(closes):
        is_green = (
            close is not None and green_level[index] is not None
            and close > green_level[index]
        )
        is_red = (
            not is_green and close is not None and red_level[index] is not None
            and close < red_level[index]
        )
        green.append(is_green)
        red.append(is_red)
        yellow.append(not is_green and not is_red)
    fast_atr = _wilder_from_first(
        true_range, max(1, int(spec["fastAtrPeriod"])))
    slow_atr = _wilder_from_first(
        true_range, max(1, int(spec["slowAtrPeriod"])))
    fast_trail = _cam_trail(closes, fast_atr, spec["fastAtrMultiplier"])
    slow_trail = _cam_trail(closes, slow_atr, spec["slowAtrMultiplier"])
    buy = _cam_cross(fast_trail, slow_trail, "over")
    sell = _cam_cross(fast_trail, slow_trail, "under")
    sticky_buy, sticky_sell = _cam_sticky(buy, sell)
    return {
        "greenLevel": green_level,
        "redLevel": red_level,
        "green": green,
        "red": red,
        "yellow": yellow,
        "fastTrail": fast_trail,
        "slowTrail": slow_trail,
        "buy": buy,
        "sell": sell,
        "stickyBuy": sticky_buy,
        "stickySell": sticky_sell,
        "buyBarsAgo": _cam_bars_since(buy),
        "sellBarsAgo": _cam_bars_since(sell),
        "ema": _ema(closes, max(1, int(spec["emaLength"]))),
        "sma": _sma(closes, max(1, int(spec["smaLength"]))),
    }


def _obv(closes: list[float | None], volumes: list[float | None]) -> list[float | None]:
    out: list[float | None] = [0.0] * len(closes)
    for i in range(1, len(closes)):
        previous = out[i - 1]
        close = closes[i]
        prior_close = closes[i - 1]
        volume = volumes[i]
        if previous is None or close is None or prior_close is None or volume is None:
            out[i] = previous
            continue
        if close > prior_close:
            out[i] = previous + volume
        elif close < prior_close:
            out[i] = previous - volume
        else:
            out[i] = previous
    return out


def _obv_spike_rsi(
    closes: list[float | None],
    volumes: list[float | None],
) -> list[float | None]:
    obv = _obv(closes, volumes)
    obv_rsi = _rsi(obv, 3)
    obv_roc = _roc(obv_rsi, 1)
    guarded: list[float | None] = [None] * len(obv_roc)
    for i in range(1, len(obv_roc)):
        previous = obv_rsi[i - 1]
        if previous is None or previous == 0:
            continue
        guarded[i] = obv_roc[i]
    return _rsi(guarded, 2)


def _catr(closes: list[float | None], bars: list, period: int = 14) -> list[float | None]:
    atr = _atr(bars, period)
    out: list[float | None] = [None] * len(closes)
    for i in range(1, len(closes)):
        previous_close = closes[i - 1]
        close = closes[i]
        previous_atr = atr[i - 1]
        if (previous_close is None or close is None or previous_atr is None
                or previous_atr <= 0):
            continue
        out[i] = (close - previous_close) / previous_atr
    return out


def _weighted_count(condition: list[bool | None], lookback: int,
                    half_life: float) -> list[float]:
    out: list[float] = [0.0] * len(condition)
    if lookback <= 0 or half_life <= 0:
        return out
    for i in range(len(condition)):
        total = 0.0
        for age in range(min(i + 1, lookback)):
            if condition[i - age]:
                total += 0.5 ** (age / half_life)
        out[i] = total
    return out


def _rolling(values: list[float | None], period: int, mode: str) -> list[float | None]:
    out: list[float | None] = [None] * len(values)
    if period <= 0:
        return out
    for i in range(len(values)):
        if i < period - 1:
            continue
        window = values[i - period + 1:i + 1]
        if any(value is None for value in window):
            continue
        clean = [value for value in window if value is not None]
        if mode == "min":
            out[i] = min(clean)
        elif mode == "max":
            out[i] = max(clean)
        else:
            out[i] = sum(clean) / len(clean)
    return out


def _count(values: list[bool | None], period: int) -> list[float | None]:
    out: list[float | None] = [None] * len(values)
    if period <= 0:
        return out
    for i in range(len(values)):
        if i < period - 1:
            continue
        window = values[i - period + 1:i + 1]
        out[i] = float(sum(1 for value in window if value))
    return out


def _count_available(values: list[bool | None], period: int) -> list[float | None]:
    """Count over up to `period` bars, without a warm-up null prefix."""
    out: list[float | None] = [None] * len(values)
    if period <= 0:
        return out
    for i in range(len(values)):
        window = values[max(0, i - period + 1):i + 1]
        out[i] = float(sum(1 for value in window if value))
    return out


def _cross(left: list[float | None], right: list[float | None],
           direction: str) -> list[bool | None]:
    out: list[bool | None] = [None] * len(left)
    for i in range(1, len(left)):
        a0, b0, a1, b1 = left[i - 1], right[i - 1], left[i], right[i]
        if a0 is None or b0 is None or a1 is None or b1 is None:
            out[i] = False
        elif direction == "over":
            out[i] = a0 <= b0 and a1 > b1
        else:
            out[i] = a0 >= b0 and a1 < b1
    return out


def _row_value(row: dict, name: str) -> float | None:
    keys = {
        "MCAP": "marketCap",
        "RS": "rsRating",
        "RSI_ROC": "rsiRoc",
        "CHG1D": "chg1d",
        "CHG1M": "chg1m",
        "BETA": "beta1y",
    }
    if name.upper() == "CMF_BULL_DIV_COUNT":
        cmf = row.get("cmf") or {}
        value = cmf.get("bullDivCount") if isinstance(cmf, dict) else None
        return float(value) if isinstance(value, (int, float)) else 0.0
    if name.upper() == "OBV_SPIKE_RSI":
        value = row.get("obvSpikeRsi")
        return float(value) if isinstance(value, (int, float)) else None
    if name.upper() == "OBV_SPIKE":
        value = row.get("obvSpikeRsi")
        return float(value > 90) if isinstance(value, (int, float)) else None
    upper = name.upper()
    if upper.startswith("EP9_") or upper == "SUGAR_BABY_SCORE":
        ep9 = row.get("ep9") or {}
        keys = {"SUGAR_BABY_SCORE": "score"}
        for window in ("1M", "3M", "6M", "1Y"):
            keys[f"EP9_BULL_{window}"] = f"bull{window}"
            keys[f"EP9_BEAR_{window}"] = f"bear{window}"
            keys[f"EP9_TOTAL_{window}"] = f"total{window}"
        value = ep9.get(keys.get(upper, "")) if isinstance(ep9, dict) else None
        return float(value) if isinstance(value, (int, float)) else 0.0
    key = keys.get(name.upper(), name.lower())
    value = row.get(key)
    if value is None:
        value = row.get(name)
    return float(value) if isinstance(value, (int, float)) else None


class _Context:
    def __init__(self, bars: list, row: dict, weekly: list | None = None):
        self.bars = bars
        self.row = row
        self.length = len(bars)
        self.close = _dict_series(bars, "c") if bars and isinstance(bars[0], dict) \
            else _price_series(bars, 4)
        self.open = _dict_series(bars, "o") if bars and isinstance(bars[0], dict) \
            else _price_series(bars, 1)
        self.high = _dict_series(bars, "h") if bars and isinstance(bars[0], dict) \
            else _price_series(bars, 2)
        self.low = _dict_series(bars, "l") if bars and isinstance(bars[0], dict) \
            else _price_series(bars, 3)
        self.volume = _dict_series(bars, "v") if bars and isinstance(bars[0], dict) \
            else _price_series(bars, 6)
        self.adjusted = _dict_series(bars, "a") if bars and isinstance(bars[0], dict) \
            else _price_series(bars, 5)
        self.weekly = _Context(weekly, row) if weekly else None
        self.types: dict[int, str] = {}
        self._dss: tuple[list, list] | None = None
        self._stoch: tuple[list, list] | None = None

    def kind(self, node) -> str:
        key = id(node)
        if key not in self.types:
            self.types[key] = _infer(node)
        return self.types[key]

    def dss_pair(self) -> tuple[list, list]:
        if self._dss is None:
            self._dss = _dss_pair(self.bars)
        return self._dss

    def stoch_pair(self) -> tuple[list, list]:
        if self._stoch is None:
            self._stoch = _stoch_pair(self.bars)
        return self._stoch

def _scalar(node, ctx: _Context) -> float:
    values = _eval_number(node, ctx)
    value = next((item for item in reversed(values) if item is not None), None)
    if value is None:
        raise FormulaError("value is unavailable", getattr(node, "position", 0))
    return value


def _period(node, ctx: _Context) -> int:
    values = _eval_number(node, ctx)
    value = next((item for item in reversed(values) if item is not None), None)
    if value is None:
        raise FormulaError("period is unavailable", getattr(node, "position", 0))
    period = int(value)
    if period != value or not 1 <= period <= MAX_PERIOD:
        raise FormulaError(f"period must be an integer from 1 to {MAX_PERIOD}",
                           getattr(node, "position", 0))
    return period


def _variable_series(node: VariableNode, ctx: _Context) -> list[float | None]:
    name = node.name
    if name.startswith("W") and len(name) > 1:
        if ctx.weekly is None:
            return [None] * ctx.length
        return _align_weekly(
            _variable_series(VariableNode(name[1:], node.position), ctx.weekly),
            ctx)
    if name == "O":
        return ctx.open
    if name == "H":
        return ctx.high
    if name == "L":
        return ctx.low
    if name == "C":
        return ctx.close
    if name == "V":
        return ctx.volume
    if name == "A":
        return ctx.adjusted
    if name == "RSI_ROC":
        series = _rsi(_roc(ctx.adjusted, 1), 3)
        value = _row_value(ctx.row, name)
        if value is not None and series:
            series[-1] = value
        return series
    if name == "OBV_SPIKE_RSI":
        series = _obv_spike_rsi(ctx.adjusted, ctx.volume)
        value = _row_value(ctx.row, name)
        if value is not None and series:
            series[-1] = value
        return series
    if name == "OBV_SPIKE":
        series = [
            None if value is None else (1.0 if value > 90 else 0.0)
            for value in _obv_spike_rsi(ctx.adjusted, ctx.volume)
        ]
        value = _row_value(ctx.row, name)
        if value is not None and series:
            series[-1] = value
        return series
    if name == "CATR":
        return _catr(ctx.close, ctx.bars)
    if name == "DSS":
        return list(ctx.dss_pair()[0])
    if name == "DSS_TRIGGER":
        return list(ctx.dss_pair()[1])
    if name == "STOCH_K":
        return list(ctx.stoch_pair()[0])
    if name == "STOCH_D":
        return list(ctx.stoch_pair()[1])
    if name in _ROW_VARS:
        value = _row_value(ctx.row, name)
        return [value] * ctx.length
    if name == "ROC1":
        return _roc(ctx.close, 1)
    if name == "TR":
        return _true_range(ctx.bars)
    match = _PRICE_OFFSET_RE.match(name)
    if match:
        base = {"O": ctx.open, "H": ctx.high, "L": ctx.low,
                "C": ctx.close, "V": ctx.volume, "A": ctx.adjusted}[match.group(1)]
        return _shift(base, int(match.group(2)))
    match = _TR_OFFSET_RE.match(name)
    if match:
        return _shift(_true_range(ctx.bars), int(match.group(1)))
    match = _INDICATOR_RE.match(name)
    if match:
        kind, period = match.group(1), int(match.group(2))
        if kind == "AVGC":
            return _sma(ctx.close, period)
        if kind == "AVGV":
            return _sma(ctx.volume, period)
        if kind == "SMA":
            return _sma(ctx.close, period)
        if kind == "EMA":
            return _ema(ctx.close, period)
        if kind == "RSI":
            return _rsi(ctx.close, period)
        if kind == "ATR":
            return _atr(ctx.bars, period)
        if kind == "ADR":
            return _adr(ctx.high, ctx.low, period)
        if kind == "ZVR":
            return _zvr(ctx.volume, period)
        if kind == "MINV":
            return _rolling(ctx.volume, period, "min")
        if kind == "MAXV":
            return _rolling(ctx.volume, period, "max")
    raise FormulaError(f"unknown variable {name}", node.position)




def _numeric_call(node: CallNode, ctx: _Context) -> list[float | None]:
    name = node.name
    if name in ("SMA", "EMA", "HMA", "HHV", "LLV"):
        if name in ("SMA", "EMA") and len(node.args) == 1:
            values = ctx.close
            period = _period(node.args[0], ctx)
        else:
            values = _eval_number(node.args[0], ctx)
            period = _period(node.args[1], ctx)
        if name == "SMA":
            return _sma(values, period)
        if name == "EMA":
            return _ema(values, period)
        if name == "HMA":
            return _hma(values, period)
        return _rolling(values, period, "min" if name == "LLV" else "max")
    if name == "RSI":
        if len(node.args) == 1:
            return _rsi(ctx.close, _period(node.args[0], ctx))
        return _rsi(_eval_number(node.args[0], ctx), _period(node.args[1], ctx))
    if name == "ATR":
        return _atr(ctx.bars, _period(node.args[0], ctx))
    if name == "ADR":
        return _adr(ctx.high, ctx.low, _period(node.args[0], ctx))
    if name == "CMF":
        return _cmf(ctx.bars, _period(node.args[0], ctx))
    if name == "ZVR":
        return _zvr(ctx.volume, _period(node.args[0], ctx))
    if name in ("MINV", "MAXV", "AVGV"):
        period = _period(node.args[0], ctx)
        mode = {"MINV": "min", "MAXV": "max", "AVGV": "avg"}[name]
        return _rolling(ctx.volume, period, mode)
    if name == "AVGC":
        return _sma(ctx.close, _period(node.args[0], ctx))
    if name == "ABS":
        return [None if value is None else abs(value)
                for value in _eval_number(node.args[0], ctx)]
    if name in ("MAX", "MIN"):
        left = _eval_number(node.args[0], ctx)
        right = _eval_number(node.args[1], ctx)
        pick = max if name == "MAX" else min
        return [None if a is None or b is None else pick(a, b)
                for a, b in zip(left, right)]
    if name == "COUNT":
        condition = _eval_bool(node.args[0], ctx)
        return _count_available(condition, _period(node.args[1], ctx))
    if name == "ROC":
        return _roc(ctx.close, _period(node.args[0], ctx))
    if name == "WEIGHTED_COUNT":
        condition = _eval_bool(node.args[0], ctx)
        lookback = _period(node.args[1], ctx)
        half_life = _scalar(node.args[2], ctx)
        if half_life <= 0:
            raise FormulaError("half-life must be greater than zero",
                               node.args[2].position)
        return _weighted_count(condition, lookback, half_life)
    if name == "IF":
        condition = _eval_bool(node.args[0], ctx)
        left = _eval_number(node.args[1], ctx)
        right = _eval_number(node.args[2], ctx)
        return [a if truth else b
                for truth, a, b in zip(condition, left, right)]
    raise FormulaError(f"{name} is not numeric", node.position)




def _eval_number(node, ctx: _Context) -> list[float | None]:
    if isinstance(node, NumberNode):
        return [node.value] * ctx.length
    if isinstance(node, VariableNode):
        return _variable_series(node, ctx)
    if isinstance(node, OffsetNode):
        return _shift(_eval_number(node.node, ctx), node.bars)
    if isinstance(node, UnaryNode):
        values = _eval_number(node.node, ctx)
        if node.op == "+":
            return values
        return [None if value is None else -value for value in values]
    if isinstance(node, BinaryNode):
        left = _eval_number(node.left, ctx)
        right = _eval_number(node.right, ctx)
        out: list[float | None] = []
        for a, b in zip(left, right):
            if a is None or b is None:
                out.append(None)
            elif node.op == "+":
                out.append(a + b)
            elif node.op == "-":
                out.append(a - b)
            elif node.op == "*":
                out.append(a * b)
            elif node.op == "/":
                out.append(None if b == 0 else a / b)
            else:
                out.append(None if b == 0 else a % b)
        return out
    if isinstance(node, CallNode):
        return _numeric_call(node, ctx)
    raise FormulaError("expected a numeric expression",
                       getattr(node, "position", 0))


def _eval_bool(node, ctx: _Context) -> list[bool | None]:
    if isinstance(node, VariableNode):
        if node.name in _DSS_BOOL_VARS:
            smooth, trigger = ctx.dss_pair()
            return _dss_bool_series(node.name, smooth, trigger)
        if node.name.startswith("W") and ctx.weekly is not None:
            base = node.name[1:]
            if base in _DSS_BOOL_VARS:
                nested = _eval_bool(
                    VariableNode(base, node.position), ctx.weekly)
                return _align_weekly(nested, ctx)
        raise FormulaError("expected a boolean variable", node.position)
    if isinstance(node, OffsetNode):
        return _shift(_eval_bool(node.node, ctx), node.bars)
    if isinstance(node, CompareNode):
        left = _eval_number(node.left, ctx)
        right = _eval_number(node.right, ctx)
        out: list[bool | None] = []
        for a, b in zip(left, right):
            if a is None or b is None:
                out.append(None)
            elif node.op in ("=", "=="):
                out.append(a == b)
            elif node.op in ("!=", "<>"):
                out.append(a != b)
            elif node.op == ">":
                out.append(a > b)
            elif node.op == ">=":
                out.append(a >= b)
            elif node.op == "<":
                out.append(a < b)
            else:
                out.append(a <= b)
        return out
    if isinstance(node, BoolNode):
        left = _eval_bool(node.left, ctx)
        right = _eval_bool(node.right, ctx)
        if node.op == "and":
            return [bool(a) and bool(b) for a, b in zip(left, right)]
        return [bool(a) or bool(b) for a, b in zip(left, right)]
    if isinstance(node, NotNode):
        return [not bool(value) for value in _eval_bool(node.node, ctx)]
    if isinstance(node, CallNode):
        if node.name in ("CROSSOVER", "CROSSUNDER"):
            return _cross(
                _eval_number(node.args[0], ctx),
                _eval_number(node.args[1], ctx),
                "over" if node.name == "CROSSOVER" else "under",
            )
        if node.name in ("CROSSES_UP", "CROSSES_DOWN"):
            direction = "over" if node.name == "CROSSES_UP" else "under"
            if len(node.args) == 1:
                return _cross(
                    ctx.close, _eval_number(node.args[0], ctx), direction)
            return _cross(
                _eval_number(node.args[0], ctx),
                _eval_number(node.args[1], ctx),
                direction,
            )
        if node.name in ("BETWEEN", "OUTSIDE"):
            values = _eval_number(node.args[0], ctx)
            low = _eval_number(node.args[1], ctx)
            high = _eval_number(node.args[2], ctx)
            out: list[bool | None] = []
            for value, bottom, top in zip(values, low, high):
                if value is None or bottom is None or top is None:
                    out.append(None)
                elif node.name == "BETWEEN":
                    out.append(bottom <= value <= top)
                else:
                    out.append(value < bottom or value > top)
            return out
        if node.name == "CONSECUTIVE":
            period = _period(node.args[1], ctx)
            counts = _count(_eval_bool(node.args[0], ctx), period)
            return [count is not None and count == period for count in counts]
        if node.name == "WITHIN":
            period = _period(node.args[1], ctx)
            counts = _count(_eval_bool(node.args[0], ctx), period)
            return [count is not None and count >= 1 for count in counts]
        if node.name == "IF":
            condition = _eval_bool(node.args[0], ctx)
            if ctx.kind(node.args[1]) == "bool":
                left = _eval_bool(node.args[1], ctx)
                right = _eval_bool(node.args[2], ctx)
                return [a if truth else b
                        for truth, a, b in zip(condition, left, right)]
    raise FormulaError("expected a boolean expression",
                       getattr(node, "position", 0))


def evaluate_value(compiled: CompiledFormula, bars: list, row: dict,
                   weekly: list | None = None):
    if not bars:
        return False if compiled.kind == "bool" else 0.0
    ctx = _Context(bars, row, weekly=weekly)
    if compiled.kind == "bool":
        values = _eval_bool(compiled.ast, ctx)
        return bool(values[-1]) if values else False
    values = _eval_number(compiled.ast, ctx)
    value = values[-1] if values else None
    return float(value) if isinstance(value, (int, float)) else 0.0


def _bar_date(bar) -> str | None:
    if isinstance(bar, dict):
        value = bar.get("time") or bar.get("d")
    elif isinstance(bar, (list, tuple)) and bar:
        value = bar[0]
    else:
        value = None
    return str(value) if value not in (None, "") else None


def highlight_dates(compiled: CompiledFormula, bars: list, row: dict,
                    weekly: list | None = None,
                    minimum: float | None = None) -> list[str]:
    """Dates where a boolean formula is true, or a numeric one meets minimum.

    ``minimum=None`` means numeric formulas use truthiness (the global-formula
    semantics). Boolean formulas ignore ``minimum``.
    """
    if not bars:
        return []
    ctx = _Context(bars, row, weekly=weekly)
    if compiled.kind == "bool":
        flags = _eval_bool(compiled.ast, ctx)
    else:
        values = _eval_number(compiled.ast, ctx)
        if minimum is None:
            flags = [value is not None and bool(value) for value in values]
        else:
            threshold = float(minimum)
            flags = [value is not None and float(value) >= threshold
                     for value in values]
    dates: list[str] = []
    for bar, flag in zip(bars, flags):
        if not flag:
            continue
        date = _bar_date(bar)
        if date:
            dates.append(date)
    return dates


def evaluate(compiled: CompiledFormula, bars: list, row: dict,
             weekly: list | None = None) -> bool:
    return bool(evaluate_value(compiled, bars, row, weekly=weekly))


def ttm_squeeze_levels(bars: list) -> list:
    """Per-bar TTM squeeze level (0 none, 1 low, 2 mid, 3 high)."""
    return list(_ttm_series(bars or []).get("squeeze") or [])


def average_daily_range(bars: list, period: int = 20) -> float | None:
    """Latest ADR value as a percentage, or None without a full window."""
    values = _adr(
        _bar_column(bars, "h", 2), _bar_column(bars, "l", 3), period)
    value = values[-1] if values else None
    return float(value) if isinstance(value, (int, float)) else None
