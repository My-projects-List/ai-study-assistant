# Study Bot

Turn any PDF or text note into seven ways to study it: a cheat sheet, flashcards, a quiz, a visual map, a story,
mnemonics and a memory palace. Ask follow-up questions about the material in an "Ask AI" tab.

I built it for my own system design and AI interview prep: reading a 40-page chapter once doesn't stick, but
quizzing myself on it, and seeing the same idea as a table, a story and a mnemonic, does.

![Cheat sheet tab](docs/cheat-sheet.png)
![Quiz tab](docs/quiz.png)

## How it works

```
 PDF / note ──> FastAPI backend ──> prompt (document text + output format)
                    │
                    ├─> Claude (Claude Code CLI, tools disabled) ──┐   streams <TAB:name>{json}</TAB:name>
                    │        fails before any tab?                 ├─> each tab is parsed and sent to the UI
                    └─> local Ollama model (qwen2.5:3b) ───────────┘   as soon as it closes (SSE)
                                                                    │
                                                  cache/<same path>.json  (generated once, instant after)
```

- **Streaming tabs.** The model writes each tab inside `<TAB:name>` tags. The backend parses a tab the moment its
  closing tag arrives and pushes it over Server-Sent Events, so the cheat sheet shows up in seconds instead of after
  the whole response.
- **Fallback to a local model.** In the default `claude+ollama` mode, if Claude fails before the first tab (not
  installed, logged out, usage limit), the same prompt runs on a local Ollama model. Tested by simulating a missing
  Claude CLI: all 7 tabs came back from `qwen2.5:3b` in about a minute.
- **Cache first.** Results are stored as JSON under `cache/`, mirroring the source path. Opening a file again costs
  nothing; "Regen All" rebuilds it, and "Fix Missing" regenerates only tabs that are missing or under-filled.
- **Background jobs.** Generation runs on the server, so you can keep browsing while a file (or a whole folder, with
  bulk generation) is processed. One Claude call runs at a time (a global lock); Ollama calls are capped by a semaphore.
- **Safe with untrusted documents.** Document text goes into the prompt, so the Claude CLI runs with every tool
  disabled (`--tools ""`). A malicious PDF can change the text it gets back, but it can't make the model run commands.
- **Output checks.** Each tab has minimum counts (for example at least 8 flashcards, 8 quiz questions and 6
  cheat-sheet bullets). Under-filled tabs are flagged so weak output from a small model gets caught.

## Design decisions

| Decision | Why | Trade-off |
|---|---|---|
| Claude Code CLI instead of an API key | Uses an existing Claude login, no key to manage | One call at a time; needs the CLI installed |
| Tagged streaming instead of one big JSON | First tab in seconds; one broken tab doesn't break the rest | Custom parser for the tag format |
| Ollama fallback | Still works when Claude is unavailable | Small local model gives simpler content |
| JSON files instead of a database | Zero setup, easy to inspect and back up | Not built for many users |
| Haiku model by default | Fast and cheap enough for 7 tabs per document | Less depth than larger models |

## Run it

Requirements: Python 3.10+, Node.js 18+, the [Claude Code CLI](https://claude.ai/code) (run `claude login` once).
Optional: [Ollama](https://ollama.com) for the local fallback (`ollama pull qwen2.5:3b`).

```bash
git clone <this repo>
cd study-bot
mkdir -p pdfs/Samples && cp samples/caching-strategies.txt pdfs/Samples/
./start.sh
```

Open http://localhost:5173, pick `Samples / caching-strategies`, and the tabs stream in. Upload your own PDFs or
paste notes from the sidebar.

`start.sh` creates the Python virtual environment, installs the frontend packages, and starts the FastAPI backend
(port 8000) and the Vite dev server (port 5173). Change the backend in `backend/claude_generator.py`:
`MODE = "claude+ollama"` (default), `"claude"` or `"ollama"`.

### Phone access

Start both servers with `--host` (`uvicorn main:app --port 8000 --host 0.0.0.0` and `npm run dev -- --host`), open
`http://<your-computer-ip>:5173` on the phone, and add it to the home screen. On a phone the app is read-only: it
shows everything already generated; uploads and generation happen on the computer.

### Static export

`python3 scripts/export_static.py` copies cached content into the frontend, then
`cd frontend && VITE_STATIC_MODE=true npm run build` makes a read-only site. `deploy_static.sh` publishes it to S3
(with optional CloudFront), GitHub Pages or Netlify.

## Project layout

```
backend/
  main.py              FastAPI routes: file tree, upload, generation (SSE), bulk jobs, trash, Ask AI
  claude_generator.py  Prompts, tab parser, Claude CLI + Ollama backends, fallback, output checks
  blog_generator.py    Optional blog / LinkedIn summary of a generated note
  metrics.py           Generation timing per folder
frontend/src/
  App.tsx              Layout and state
  components/          Sidebar, tabs (cheat sheet, flashcards, quiz, ...), search, trash
scripts/               Bulk generation, missing-tab repair, status, static export
samples/               An original sample note to try the app
```

`pdfs/`, `cache/` and `trash/` are created at runtime and are not committed.

## Limitations and next steps

- Accuracy is not measured yet. Next: an eval set of documents with a check that every quiz answer and flashcard is
  supported by the source text.
- Single user, local only.
- The Claude CLI must be installed on the machine that runs the backend.

## License

MIT, see [LICENSE](LICENSE).
