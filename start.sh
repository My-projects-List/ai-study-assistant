#!/bin/bash
set -e

RESET='\033[0m'
BOLD='\033[1m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
RED='\033[0;31m'

echo -e "${BOLD}🧠 Study Bot${RESET}"
echo "----------------------------"

# ── Read MODE from claude_generator.py ────────────────────────────────────
MODE=$(grep -E '^MODE\s*=' backend/claude_generator.py | head -1 | sed 's/.*"\(.*\)".*/\1/')
if [[ -z "$MODE" ]]; then
  echo -e "${RED}Error: could not read MODE from backend/claude_generator.py${RESET}"
  exit 1
fi
echo -e "Generation mode: ${BOLD}${MODE}${RESET}"

OLLAMA_PID=""

# ── Claude CLI (needed for "claude" or "claude+ollama") ───────────────────
if [[ "$MODE" == "claude" || "$MODE" == "claude+ollama" ]]; then
  if ! command -v claude &>/dev/null; then
    echo -e "${RED}Error: 'claude' CLI not found (MODE=${MODE}).${RESET}"
    echo "Install Claude Code from https://claude.ai/code and run 'claude login' once."
    exit 1
  fi
  echo -e "${GREEN}Claude CLI found${RESET}"
fi

# ── Ollama (needed for "ollama" or "claude+ollama") ───────────────────────
USE_OLLAMA=0
if [[ "$MODE" == "ollama" || "$MODE" == "claude+ollama" ]]; then
  if command -v ollama &>/dev/null; then
    USE_OLLAMA=1
  elif [[ "$MODE" == "ollama" ]]; then
    echo -e "${RED}Error: 'ollama' not found (MODE=ollama).${RESET}"
    echo "Install from https://ollama.com and run: ollama pull qwen2.5:3b"
    exit 1
  else
    echo -e "${YELLOW}Ollama not installed: the local fallback is off (Claude only).${RESET}"
  fi
fi

if [[ "$USE_OLLAMA" == "1" ]]; then

  if ! curl -sf http://localhost:11434 &>/dev/null; then
    echo -e "${YELLOW}Starting Ollama...${RESET}"
    ollama serve &>/dev/null &
    OLLAMA_PID=$!
    for i in $(seq 1 15); do
      sleep 1
      if curl -sf http://localhost:11434 &>/dev/null; then break; fi
    done
    echo -e "${GREEN}Ollama started${RESET}"
  else
    echo -e "${GREEN}Ollama already running${RESET}"
  fi

  if ! ollama list 2>/dev/null | grep -q "qwen2.5:3b"; then
    echo -e "${YELLOW}Pulling qwen2.5:3b (one-time, ~4.7 GB)...${RESET}"
    ollama pull qwen2.5:3b
  fi
fi

mkdir -p pdfs cache

# ── Clear ports ────────────────────────────────────────────────────────────
for PORT in 8000 5173; do
  PIDS=$(lsof -ti:$PORT 2>/dev/null || true)
  if [ -n "$PIDS" ]; then
    echo -e "${YELLOW}Clearing port $PORT...${RESET}"
    kill -9 $PIDS 2>/dev/null || true
    sleep 0.5
  fi
done

# ── Backend ────────────────────────────────────────────────────────────────
echo -e "${YELLOW}Setting up backend...${RESET}"
cd backend

if [ ! -d ".venv" ]; then
  python3 -m venv .venv
fi
source .venv/bin/activate
pip install -r requirements.txt -q

echo -e "${GREEN}Starting backend on http://0.0.0.0:8000${RESET}"
uvicorn main:app --port 8000 --reload --host 0.0.0.0 &
BACKEND_PID=$!
deactivate
cd ..

sleep 1

# ── Frontend ───────────────────────────────────────────────────────────────
echo -e "${YELLOW}Setting up frontend...${RESET}"
cd frontend

if [ ! -d "node_modules" ]; then
  npm install
fi

echo -e "${GREEN}Starting frontend on http://0.0.0.0:5173${RESET}"
npm run dev -- --host &
FRONTEND_PID=$!
cd ..

LAN_IP=$(ipconfig getifaddr en0 2>/dev/null || ipconfig getifaddr en1 2>/dev/null || echo "")

echo ""
echo -e "${BOLD}✅  Study Bot is running!${RESET}"
echo -e "   Desktop: ${YELLOW}http://localhost:5173${RESET}"
if [ -n "$LAN_IP" ]; then
  echo -e "   Mobile:  ${YELLOW}http://${LAN_IP}:5173${RESET}  (same WiFi required)"
fi
echo ""
echo -e "   Drop PDFs into ${YELLOW}pdfs/${RESET} — they'll appear as tabs automatically."
echo -e "   Press ${BOLD}Ctrl+C${RESET} to stop."
echo ""

cleanup() {
  echo ""
  echo "Stopping..."
  kill "$BACKEND_PID" "$FRONTEND_PID" 2>/dev/null || true
  if [ -n "$OLLAMA_PID" ]; then
    kill "$OLLAMA_PID" 2>/dev/null || true
  fi
  exit 0
}
trap cleanup INT TERM
wait
