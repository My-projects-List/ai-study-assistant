#!/bin/bash
set -e

BOLD='\033[1m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
RED='\033[0;31m'
CYAN='\033[0;36m'
RESET='\033[0m'

# ── Deploy target ─────────────────────────────────────────────────────────────
# Options: "s3" | "github-pages" | "netlify"
# Override: ./deploy_static.sh --s3 | --gh-pages | --netlify
# Or:       DEPLOY_TARGET=s3 ./deploy_static.sh
DEPLOY_TARGET="${DEPLOY_TARGET:-s3}"

# ── S3 config ─────────────────────────────────────────────────────────────────
# Set these or export them in your shell / .zshrc
S3_BUCKET="${S3_BUCKET:-}"          # e.g. my-studybot
S3_REGION="${S3_REGION:-us-east-1}"
# Optional CloudFront distribution ID for cache invalidation
CF_DISTRIBUTION_ID="${CF_DISTRIBUTION_ID:-}"

# ── GitHub Pages config ───────────────────────────────────────────────────────
GH_PAGES_BRANCH="gh-pages"
GH_REMOTE="origin"

# ── Parse args ────────────────────────────────────────────────────────────────
for arg in "$@"; do
  case $arg in
    --s3)         DEPLOY_TARGET="s3" ;;
    --netlify)    DEPLOY_TARGET="netlify" ;;
    --gh-pages)   DEPLOY_TARGET="github-pages" ;;
    --build-only) BUILD_ONLY=true ;;
    --force)      FORCE_DEPLOY=true ;;
  esac
done

echo -e "${BOLD}📦 Study Bot — Static Export & Deploy${RESET}"
echo -e "   Target: ${CYAN}${DEPLOY_TARGET}${RESET}"
echo "--------------------------------------"

# ── Step 1: Export content ────────────────────────────────────────────────────
echo -e "${YELLOW}Step 1: Exporting content...${RESET}"

CONTENT_DIR="frontend/public/content"
hash_content() {
  find "${CONTENT_DIR}" -type f -name "*.json" 2>/dev/null \
    | sort | xargs md5 -q 2>/dev/null | md5 -q 2>/dev/null || echo "none"
}
HASH_BEFORE=$(hash_content)

python3 scripts/export_static.py

HASH_AFTER=$(hash_content)

# Skip build+deploy if content unchanged (unless --force)
if [ "${HASH_BEFORE}" = "${HASH_AFTER}" ] && [ "${HASH_BEFORE}" != "none" ] && [ "${FORCE_DEPLOY}" != "true" ]; then
  echo ""
  echo -e "${GREEN}Content unchanged since last deploy — skipping build & deploy.${RESET}"
  echo "Run with --force to deploy anyway."
  exit 0
fi

# ── Step 2: Build ─────────────────────────────────────────────────────────────
echo ""
echo -e "${YELLOW}Step 2: Building static site...${RESET}"
cd frontend
VITE_STATIC_MODE=true npm run build
cd ..

echo ""
echo -e "${GREEN}${BOLD}✅ Build done! — frontend/dist/ is ready${RESET}"
echo ""

if [ "${BUILD_ONLY}" = "true" ]; then
  echo "Skipping deploy (--build-only)."
  exit 0
fi

# ── Step 3: Deploy ────────────────────────────────────────────────────────────

# ── S3 ─────────────────────────────────────────────────────────────────────
if [ "${DEPLOY_TARGET}" = "s3" ]; then
  if ! command -v aws &>/dev/null; then
    echo -e "${RED}AWS CLI not found.${RESET} Install with: brew install awscli"
    echo "Then run: aws configure"
    exit 1
  fi
  if [ -z "${S3_BUCKET}" ]; then
    echo -e "${RED}S3_BUCKET not set.${RESET}"
    echo "Set it in this script or export it:"
    echo "  export S3_BUCKET=my-studybot"
    echo "  ./deploy_static.sh --s3"
    exit 1
  fi

  echo -e "${YELLOW}Step 3: Syncing to s3://${S3_BUCKET}...${RESET}"

  # Sync — delete files removed from dist, set correct content-types
  aws s3 sync frontend/dist/ "s3://${S3_BUCKET}/" \
    --region "${S3_REGION}" \
    --delete \
    --cache-control "public, max-age=300" \
    --exclude "*.html" \
    --quiet

  # HTML files: no cache so users always get latest
  aws s3 sync frontend/dist/ "s3://${S3_BUCKET}/" \
    --region "${S3_REGION}" \
    --exclude "*" \
    --include "*.html" \
    --cache-control "no-cache, no-store, must-revalidate" \
    --content-type "text/html" \
    --quiet

  # Invalidate CloudFront cache if configured
  if [ -n "${CF_DISTRIBUTION_ID}" ]; then
    echo "  Invalidating CloudFront cache..."
    aws cloudfront create-invalidation \
      --distribution-id "${CF_DISTRIBUTION_ID}" \
      --paths "/*" \
      --query 'Invalidation.Id' --output text
  fi

  echo ""
  echo -e "${GREEN}${BOLD}🚀 Deployed to S3!${RESET}"
  if [ -n "${CF_DISTRIBUTION_ID}" ]; then
    echo -e "   URL: ${CYAN}https://your-cloudfront-domain.cloudfront.net${RESET}"
  else
    echo -e "   URL: ${CYAN}http://${S3_BUCKET}.s3-website-${S3_REGION}.amazonaws.com${RESET}"
    echo -e "   ${YELLOW}Tip:${RESET} Add CloudFront in front for HTTPS (free tier: 1TB/month)"
    echo "   Set CF_DISTRIBUTION_ID in this script once you create a distribution."
  fi

# ── GitHub Pages ───────────────────────────────────────────────────────────
elif [ "${DEPLOY_TARGET}" = "github-pages" ]; then
  echo -e "${YELLOW}Step 3: Deploying to GitHub Pages (branch: ${GH_PAGES_BRANCH})...${RESET}"

  if ! command -v gh &>/dev/null; then
    echo -e "${RED}Error: GitHub CLI (gh) not found.${RESET}"
    echo "Install: brew install gh && gh auth login"
    exit 1
  fi

  DIST="$(pwd)/frontend/dist"
  TMPDIR=$(mktemp -d)

  if git ls-remote --exit-code --heads "${GH_REMOTE}" "${GH_PAGES_BRANCH}" &>/dev/null; then
    git clone --depth 1 --branch "${GH_PAGES_BRANCH}" \
      "$(git remote get-url ${GH_REMOTE})" "${TMPDIR}" 2>/dev/null
    find "${TMPDIR}" -mindepth 1 -maxdepth 1 ! -name '.git' -exec rm -rf {} +
  else
    echo "  Creating new ${GH_PAGES_BRANCH} branch..."
    git clone --depth 1 "$(git remote get-url ${GH_REMOTE})" "${TMPDIR}" 2>/dev/null
    cd "${TMPDIR}"
    git checkout --orphan "${GH_PAGES_BRANCH}"
    git rm -rf . --quiet 2>/dev/null || true
    cd - >/dev/null
  fi

  cp -r "${DIST}/." "${TMPDIR}/"
  touch "${TMPDIR}/.nojekyll"

  cd "${TMPDIR}"
  git config user.email "deploy@studybot"
  git config user.name "Study Bot Deploy"
  git add -A
  COMMIT_MSG="deploy: $(date '+%Y-%m-%d %H:%M') — $(find . -type f ! -path './.git/*' | wc -l | tr -d ' ') files"
  git commit -m "${COMMIT_MSG}" --quiet
  git push "${GH_REMOTE}" "${GH_PAGES_BRANCH}" --force --quiet
  cd - >/dev/null
  rm -rf "${TMPDIR}"

  REPO=$(git remote get-url origin | sed 's/.*github.com[:/]\(.*\)\.git/\1/')
  OWNER=$(echo "${REPO}" | cut -d/ -f1)
  REPONAME=$(echo "${REPO}" | cut -d/ -f2)

  echo ""
  echo -e "${GREEN}${BOLD}🚀 Deployed to GitHub Pages!${RESET}"
  echo -e "   URL: ${CYAN}https://${OWNER}.github.io/${REPONAME}/${RESET}"
  echo -e "   ${YELLOW}First time?${RESET} Enable: GitHub → Settings → Pages → Branch: ${GH_PAGES_BRANCH}"

# ── Netlify ────────────────────────────────────────────────────────────────
elif [ "${DEPLOY_TARGET}" = "netlify" ]; then
  if ! command -v netlify &>/dev/null; then
    echo -e "${RED}Netlify CLI not found.${RESET} Install: npm install -g netlify-cli && netlify login"
    exit 1
  fi
  echo -e "${YELLOW}Step 3: Deploying to Netlify...${RESET}"
  netlify deploy --prod --dir=frontend/dist
  echo ""
  echo -e "${GREEN}${BOLD}🚀 Deployed to Netlify!${RESET}"

else
  echo -e "${RED}Unknown DEPLOY_TARGET: ${DEPLOY_TARGET}${RESET}"
  echo "Usage: ./deploy_static.sh [--s3 | --gh-pages | --netlify] [--force] [--build-only]"
  exit 1
fi
