# 🤖 Wiki-Bot

A chatbot that reaches out to **Wikipedia**, reads a real article, *thinks it
through*, throws away the data it doesn't need, and answers your question with
facts — plus a source link so you can check it.

Ask it things like:

- *how does a Q400 work*
- *what is a black hole*
- *who was Alan Turing*

Built with **Python** (backend) and **HTML / CSS / JS** (frontend). No
frameworks, no install — it runs on the Python standard library.

---

## How it works (the "thought process")

When you ask a question, the backend runs this pipeline and shows you each step:

1. **Parse** your question into search terms — filler words like *how, does,
   work* are stripped, leaving the real keywords (`q400`).
2. **Search** the live Wikipedia API for matching articles.
3. **Open** the best-matching article and pull its full plain text.
4. **Clean** the text — remove citation markers `[1]`, pronunciation notes,
   and extra whitespace.
5. **Rank** every sentence by how well it matches your keywords, and keep only
   the most relevant few (this is the "scrap out data it doesn't need" part).
6. **Answer** — the kept sentences are sent back to the chat, with a source link.

Everything it says is real text pulled from Wikipedia, so it never invents
facts. It's a **retrieval + extractive-summary** bot, not a large language
model — an honest, transparent design you can read end to end.

---

## Run it

```bash
python3 app.py
```

Then open **http://localhost:8000** in your browser and start asking.

That's it — no `pip install` needed.

---

## Files

| File         | What it does                                                        |
|--------------|---------------------------------------------------------------------|
| `app.py`     | HTTP server + the Wikipedia pipeline (search -> clean -> rank).     |
| `index.html` | The chat page.                                                      |
| `style.css`  | Styling — dark theme, chat bubbles, the 🧠 thought-process panel.    |
| `app.js`     | Front-end logic — sends your question, renders the answer + steps.  |

---

## Network note

Wiki-Bot needs outbound access to `en.wikipedia.org`. It works out of the box
on a normal machine. If you're running inside a **restricted/sandboxed
environment** with an egress allowlist (for example, some cloud dev
containers), Wikipedia may be blocked and the bot will show a warning instead
of an answer — that's the network policy, not a bug. Add `en.wikipedia.org` to
the allowlist, or run it locally, and it works.
