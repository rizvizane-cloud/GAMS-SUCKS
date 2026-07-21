"""
Wiki-Bot backend
================
A tiny, zero-dependency HTTP server that powers a retrieval chatbot.

Given a question like "how does a Q400 work", it:
  1. Parses the question into search terms (strips filler words).
  2. Searches the real Wikipedia API.
  3. Fetches the best-matching article.
  4. Cleans the raw text (removes citations, pronunciation cruft, whitespace).
  5. Ranks sentences by how relevant they are to the question.
  6. Returns the useful bits + a visible "thought process".

It is honest about what it is: a retrieval + extractive-summary bot, not an
LLM. Everything it returns is real text pulled from Wikipedia, so it never
makes facts up.

Run:  python3 app.py     then open http://localhost:8000
"""

import json
import re
import urllib.parse
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

WIKI_API = "https://en.wikipedia.org/w/api.php"
USER_AGENT = "WikiBot/1.0 (educational chatbot demo)"
HERE = Path(__file__).parent

# Words that carry no search meaning — dropped when building the query.
STOPWORDS = {
    "how", "does", "do", "did", "is", "are", "was", "were", "the", "a", "an",
    "what", "who", "when", "where", "why", "which", "work", "works", "working",
    "tell", "me", "about", "of", "to", "in", "on", "for", "and", "or", "can",
    "you", "explain", "please", "i", "want", "know", "would", "like", "it",
    "this", "that", "there", "here", "so", "some", "any", "much", "many",
}


# --------------------------------------------------------------------------- #
# Wikipedia access
# --------------------------------------------------------------------------- #
def _wiki_get(params):
    """Call the Wikipedia API and return parsed JSON."""
    params = {**params, "format": "json"}
    url = WIKI_API + "?" + urllib.parse.urlencode(params)
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    with urllib.request.urlopen(req, timeout=15) as resp:
        return json.loads(resp.read().decode("utf-8"))


def search_wikipedia(query):
    """Return a list of candidate article titles for a query."""
    data = _wiki_get({
        "action": "query",
        "list": "search",
        "srsearch": query,
        "srlimit": 5,
    })
    return [hit["title"] for hit in data.get("query", {}).get("search", [])]


def fetch_extract(title):
    """Return the plain-text intro extract for an article title, plus its URL."""
    data = _wiki_get({
        "action": "query",
        "prop": "extracts|info",
        "exintro": 0,          # full article extract (not just the intro)
        "explaintext": 1,      # plain text, no HTML
        "inprop": "url",
        "redirects": 1,
        "titles": title,
    })
    pages = data.get("query", {}).get("pages", {})
    for page in pages.values():
        if "extract" in page:
            return page["extract"], page.get("fullurl", ""), page.get("title", title)
    return "", "", title


# --------------------------------------------------------------------------- #
# The "thinking" — parse, clean, rank
# --------------------------------------------------------------------------- #
def extract_keywords(question):
    """Strip filler words to get the meaningful search terms."""
    words = re.findall(r"[A-Za-z0-9\-]+", question.lower())
    keywords = [w for w in words if w not in STOPWORDS and len(w) > 1]
    return keywords or words  # fall back to raw words if we stripped everything


def clean_text(text):
    """Remove citation markers, pronunciation notes, and collapse whitespace."""
    text = re.sub(r"\[\d+\]", "", text)              # [1] citations
    text = re.sub(r"\([^)]*(?:pronoun|IPA|/[^)]*/)[^)]*\)", "", text)  # pron. notes
    text = re.sub(r"\s+\n", "\n", text)
    text = re.sub(r"[ \t]{2,}", " ", text)
    return text.strip()


def split_sentences(text):
    """Naive sentence splitter that keeps things readable."""
    # Split on sentence-ending punctuation followed by a space + capital/end.
    parts = re.split(r"(?<=[.!?])\s+(?=[A-Z0-9])", text.replace("\n", " "))
    return [p.strip() for p in parts if len(p.strip()) > 20]


def rank_sentences(sentences, keywords, top_n=4):
    """Score each sentence by keyword overlap; return the best few, in order."""
    kw = set(keywords)
    scored = []
    for idx, sent in enumerate(sentences):
        words = set(re.findall(r"[a-z0-9\-]+", sent.lower()))
        overlap = len(words & kw)
        # Small bonus for earlier sentences (Wikipedia leads are informative).
        position_bonus = max(0, 3 - idx) * 0.25
        score = overlap + position_bonus
        if overlap > 0 or idx == 0:
            scored.append((score, idx, sent))
    scored.sort(key=lambda t: (-t[0], t[1]))
    best = scored[:top_n]
    best.sort(key=lambda t: t[1])  # restore reading order
    return [sent for _, _, sent in best]


def answer_question(question):
    """Full pipeline. Returns a dict with the answer and the thought process."""
    steps = []

    keywords = extract_keywords(question)
    query = " ".join(keywords)
    steps.append(f"Parsed your question into search terms: “{query}”.")

    titles = search_wikipedia(query)
    if not titles:
        steps.append("Searched Wikipedia — found no matching articles.")
        return {
            "answer": "I couldn't find anything on Wikipedia for that. "
                      "Try rephrasing or using a more specific term.",
            "steps": steps, "source": None, "title": None,
        }
    steps.append(f"Searched Wikipedia — top matches: {', '.join(titles[:3])}.")

    title = titles[0]
    raw, url, resolved_title = fetch_extract(title)
    if not raw:
        steps.append(f"Opened “{title}” but it had no readable extract.")
        return {
            "answer": f"I found an article called “{title}” but couldn't read "
                      "usable text from it.",
            "steps": steps, "source": url or None, "title": resolved_title,
        }
    steps.append(f"Opened the article “{resolved_title}” "
                 f"({len(raw):,} characters of raw text).")

    cleaned = clean_text(raw)
    removed = len(raw) - len(cleaned)
    steps.append(f"Cleaned the text — removed citation markers and cruft "
                 f"(~{max(removed, 0):,} characters trimmed).")

    sentences = split_sentences(cleaned)
    best = rank_sentences(sentences, keywords)
    steps.append(f"Ranked {len(sentences)} sentences by relevance to your "
                 f"keywords and kept the top {len(best)}.")

    answer = " ".join(best)
    return {
        "answer": answer,
        "steps": steps,
        "source": url or None,
        "title": resolved_title,
    }


# --------------------------------------------------------------------------- #
# HTTP server
# --------------------------------------------------------------------------- #
class Handler(BaseHTTPRequestHandler):
    def _send(self, code, body, content_type="application/json"):
        data = body.encode("utf-8") if isinstance(body, str) else body
        self.send_response(code)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def _serve_file(self, filename, content_type):
        path = HERE / filename
        if not path.exists():
            self._send(404, "Not found", "text/plain")
            return
        self._send(200, path.read_bytes(), content_type)

    def do_GET(self):
        routes = {
            "/": ("index.html", "text/html; charset=utf-8"),
            "/index.html": ("index.html", "text/html; charset=utf-8"),
            "/style.css": ("style.css", "text/css; charset=utf-8"),
            "/app.js": ("app.js", "application/javascript; charset=utf-8"),
        }
        if self.path in routes:
            self._serve_file(*routes[self.path])
        else:
            self._send(404, "Not found", "text/plain")

    def do_POST(self):
        if self.path != "/api/ask":
            self._send(404, json.dumps({"error": "not found"}))
            return
        try:
            length = int(self.headers.get("Content-Length", 0))
            payload = json.loads(self.rfile.read(length) or "{}")
            question = (payload.get("question") or "").strip()
            if not question:
                self._send(400, json.dumps({"error": "empty question"}))
                return
            result = answer_question(question)
            self._send(200, json.dumps(result))
        except Exception as exc:  # noqa: BLE001 — surface any failure to the UI
            self._send(500, json.dumps({"error": str(exc)}))

    def log_message(self, *args):
        pass  # keep the console quiet


def main(port=8000):
    server = ThreadingHTTPServer(("0.0.0.0", port), Handler)
    print(f"Wiki-Bot running at http://localhost:{port}  (Ctrl+C to stop)")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nStopped.")


if __name__ == "__main__":
    main()
