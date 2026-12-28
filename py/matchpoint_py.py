"""Python side of MatchPoint: find regexes, turn them into trees, run them.

Usage: matchpoint_py.py extract|tree|run   (JSON on stdin, JSON on stdout)
Only regexes are ever run, never the repository's code.
"""

import ast
import json
import re
import sys
import time
import warnings

import re._compiler as sre_compiler
import re._constants as sre
import re._parser as sre_parser

warnings.simplefilter("ignore")
sys.setrecursionlimit(5000)

METHODS = {
    "compile": "search", "search": "search", "match": "match", "fullmatch": "fullmatch",
    "split": "search", "sub": "search", "subn": "search", "findall": "search", "finditer": "search",
}
# Position of the flags argument when it is not given by name.
FLAGS_AT = {"compile": 1, "search": 2, "match": 2, "fullmatch": 2, "split": 3, "sub": 4, "subn": 4, "findall": 2, "finditer": 2}
FLAG_LETTERS = {
    "I": "i", "IGNORECASE": "i", "M": "m", "MULTILINE": "m", "S": "s", "DOTALL": "s",
    "X": "x", "VERBOSE": "x", "A": "a", "ASCII": "a", "U": "", "UNICODE": "", "NOFLAG": "",
}
LETTER_FLAGS = {"i": re.I, "m": re.M, "s": re.S, "x": re.X, "a": re.A}


def to_flags(letters):
    value = 0
    for c in letters:
        value |= LETTER_FLAGS[c]
    return value


# ---------- finding regexes ----------

class Finder(ast.NodeVisitor):
    def __init__(self, code):
        self.code = code
        self.modules, self.functions, self.flag_names = set(), {}, {}
        self.constants = {}
        self.path = []
        self.regexes, self.dynamic = [], []

    def prepare(self, tree):
        seen = {}
        for n in ast.walk(tree):
            if isinstance(n, ast.Import):
                self.modules |= {a.asname or a.name for a in n.names if a.name == "re"}
            elif isinstance(n, ast.ImportFrom) and n.module == "re":
                for a in n.names:
                    if a.name in METHODS:
                        self.functions[a.asname or a.name] = a.name
                    elif a.name in FLAG_LETTERS:
                        self.flag_names[a.asname or a.name] = a.name
            elif isinstance(n, ast.Name) and isinstance(n.ctx, ast.Store):
                seen[n.id] = seen.get(n.id, 0) + 1
            elif isinstance(n, ast.arg):
                seen[n.arg] = seen.get(n.arg, 0) + 1
        for n in tree.body:
            if isinstance(n, ast.Assign) and len(n.targets) == 1 and isinstance(n.targets[0], ast.Name):
                value = self.constant(n.value)
                if value is not None and seen.get(n.targets[0].id) == 1:
                    self.constants[n.targets[0].id] = value

    def constant(self, n):
        """The text of a string written in full in this file, or None."""
        if isinstance(n, ast.Constant) and isinstance(n.value, str):
            return n.value
        if isinstance(n, ast.Name):
            return self.constants.get(n.id)
        if isinstance(n, ast.BinOp) and isinstance(n.op, ast.Add):
            left, right = self.constant(n.left), self.constant(n.right)
            return None if left is None or right is None else left + right
        return None

    def flags(self, n):
        if n is None or (isinstance(n, ast.Constant) and n.value == 0):
            return ""
        if isinstance(n, ast.BinOp) and isinstance(n.op, (ast.BitOr, ast.Add)):
            left, right = self.flags(n.left), self.flags(n.right)
            return None if left is None or right is None else "".join(sorted(set(left + right)))
        if isinstance(n, ast.Attribute) and isinstance(n.value, ast.Name) and n.value.id in self.modules:
            return FLAG_LETTERS.get(n.attr)
        if isinstance(n, ast.Name) and n.id in self.flag_names:
            return FLAG_LETTERS[self.flag_names[n.id]]
        return None

    def within(self, names, node):
        self.path += names
        self.generic_visit(node)
        if names:
            del self.path[-len(names):]

    def visit_FunctionDef(self, n):
        self.within([n.name], n)

    visit_AsyncFunctionDef = visit_ClassDef = visit_FunctionDef

    def visit_Assign(self, n):
        t = n.targets[0]
        self.within([t.id] if isinstance(t, ast.Name) else [t.attr] if isinstance(t, ast.Attribute) else [], n)

    def visit_Call(self, n):
        f, name = n.func, None
        if isinstance(f, ast.Attribute) and isinstance(f.value, ast.Name) and f.value.id in self.modules:
            name = f.attr
        elif isinstance(f, ast.Name):
            name = self.functions.get(f.id)
        if name in METHODS:
            named = {k.arg: k.value for k in n.keywords}
            pattern = n.args[0] if n.args else named.get("pattern")
            at = FLAGS_AT[name]
            flag_node = named.get("flags") or (n.args[at] if len(n.args) > at else None)
            source, flags = self.constant(pattern), self.flags(flag_node)
            place = {"line": n.lineno, "context": "/".join(self.path)}
            if source is not None and flags is not None:
                self.regexes.append({"lang": "py", "source": source, "flags": flags, "method": METHODS[name], **place})
            elif pattern is not None:
                self.dynamic.append({"text": ast.get_source_segment(self.code, n) or name, **place})
        self.generic_visit(n)


def extract(code):
    try:
        code = code.removeprefix("\ufeff")
        tree = ast.parse(code)
        finder = Finder(code)
        finder.prepare(tree)
        finder.visit(tree)
    except Exception as e:  # one unusual file must not stop the others
        return {"regexes": [], "dynamic": [], "error": (str(e) or type(e).__name__)[:160]}
    return {"regexes": finder.regexes, "dynamic": finder.dynamic}


# ---------- regex to tree (same format as src/tree-js.mjs) ----------

EMPTY = {"t": "seq", "xs": []}
CHAR_OPS = {sre.LITERAL, sre.NOT_LITERAL, sre.ANY, sre.IN}


class TreeMaker:
    def __init__(self, pool):
        self.pool, self.exact, self.cache = pool, True, {}
        self.newline = [pool.index("\n")]

    def inexact(self, node=None):
        self.exact = False
        return node or EMPTY

    def members(self, item, flags):
        key = (str(item), flags)
        if key not in self.cache:
            state = sre_parser.State()
            state.flags = flags
            one = sre_compiler.compile(sre_parser.SubPattern(state, [item]), flags)
            self.cache[key] = [i for i, c in enumerate(self.pool) if one.fullmatch(c)]
        return self.cache[key]

    def word(self, flags):
        return self.members((sre.IN, [(sre.CATEGORY, sre.CATEGORY_WORD)]), flags)

    def complement(self, m):
        s = set(m)
        return [i for i in range(len(self.pool)) if i not in s]

    def seq(self, items, flags, last):
        items = list(items)
        return {"t": "seq", "xs": [self.node(x, flags, last and i == len(items) - 1) for i, x in enumerate(items)]}

    def single(self, items, flags):
        items = list(items)
        if len(items) != 1:
            return None
        op, av = items[0]
        if op in CHAR_OPS:
            return self.members(items[0], flags)
        if op is sre.SUBPATTERN and not av[1] and not av[2]:
            return self.single(av[3], flags)
        if op is sre.BRANCH:
            parts = [self.single(x, flags) for x in av[1]]
            return None if None in parts else sorted({i for p in parts for i in p})
        return None

    def node(self, item, flags, last):
        op, av = item
        if op in CHAR_OPS:
            return {"t": "char", "m": self.members(item, flags)}
        if op is sre.BRANCH:
            return {"t": "alt", "xs": [self.seq(x, flags, last) for x in av[1]]}
        if op is sre.SUBPATTERN:
            _, add, remove, inner = av
            return self.seq(inner, sre_compiler._combine_flags(flags, add, remove), last)
        if op in (sre.MAX_REPEAT, sre.MIN_REPEAT, sre.POSSESSIVE_REPEAT):
            low, high, inner = av
            tree = {"t": "rep", "x": self.seq(inner, flags, False), "min": int(low), "max": None if high is sre.MAXREPEAT else int(high)}
            return self.inexact(tree) if op is sre.POSSESSIVE_REPEAT else tree
        if op is sre.ATOMIC_GROUP:
            return self.inexact(self.seq(av, flags, last))
        if op is sre.AT:
            return self.at(av, flags, last)
        if op in (sre.ASSERT, sre.ASSERT_NOT):
            m = self.single(av[1], flags)
            if m is None:
                return self.inexact()
            negative = op is sre.ASSERT_NOT
            return {"t": "next" if av[0] == 1 else "prev", "m": self.complement(m) if negative else m, "edge": negative}
        return self.inexact()

    def at(self, where, flags, last):
        lines = self.newline if flags & re.M else []
        if where in (sre.AT_BEGINNING, sre.AT_BEGINNING_STRING):
            return {"t": "prev", "m": lines if where is sre.AT_BEGINNING else [], "edge": True}
        end = {"t": "next", "m": [], "edge": True}
        if where is sre.AT_END_STRING:
            return end
        if where is sre.AT_END:
            if flags & re.M:
                return {"t": "next", "m": lines, "edge": True}
            # `$` also matches just before one final newline.
            tree = {"t": "alt", "xs": [end, {"t": "seq", "xs": [{"t": "char", "m": self.newline}, end]}]}
            return tree if last else self.inexact(tree)
        w = self.word(flags)
        nw = self.complement(w)

        def both(a, a_edge, b, b_edge):
            return {"t": "seq", "xs": [{"t": "prev", "m": a, "edge": a_edge}, {"t": "next", "m": b, "edge": b_edge}]}

        if where is sre.AT_BOUNDARY:
            return {"t": "alt", "xs": [both(w, False, nw, True), both(nw, True, w, False)]}
        return {"t": "alt", "xs": [both(w, False, w, False), both(nw, True, nw, True)]}


def tree(regex, pool):
    try:
        parsed = sre_parser.parse(regex["source"], to_flags(regex["flags"]))
        maker = TreeMaker(pool)
        # In a full match, `$` before a final newline cannot use that newline up.
        full = regex["method"] == "fullmatch"
        result = maker.seq(parsed, parsed.state.flags, not full)
        if full:
            result = {"t": "seq", "xs": [result, {"t": "next", "m": [], "edge": True}]}
        return {"tree": result, "exact": maker.exact}
    except (re.error, RecursionError, OverflowError, ValueError) as e:
        return {"error": str(e)[:200]}


# ---------- running regexes ----------

def run(jobs):
    out = sys.stdout

    def say(x):
        out.write(json.dumps(x) + "\n")
        out.flush()

    say({"ready": True})
    for job in jobs:
        try:
            compiled = re.compile(job["source"], to_flags(job["flags"]))
            method = getattr(compiled, job["method"])
            if job.get("time"):
                start = time.perf_counter()
                method(job["strings"][0])
                say({"ms": (time.perf_counter() - start) * 1000})
                continue
            results = []
            for s in job["strings"]:
                found = []
                if job["method"] == "search":
                    for m in compiled.finditer(s):
                        found.append([m.start(), m.end(), *m.groups()])
                        if len(found) >= 50:
                            break
                else:
                    m = method(s)
                    if m:
                        found.append([m.start(), m.end(), *m.groups()])
                results.append(found)
            say({"matches": results})
        except (re.error, RecursionError, OverflowError, ValueError) as e:
            say({"error": str(e)[:200]})


def main():
    sys.stdin.reconfigure(encoding="utf-8")
    data = json.load(sys.stdin)
    command = sys.argv[1]
    if command == "run":
        run(data)
    elif command == "extract":
        json.dump([extract(code) for code in data], sys.stdout)
    elif command == "tree":
        json.dump([tree(r, data["pool"]) for r in data["regexes"]], sys.stdout)
    else:
        sys.exit(f"unknown command {command}")


if __name__ == "__main__":
    main()
