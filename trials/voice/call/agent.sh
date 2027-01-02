here="$(cd "$(dirname "$0")" && pwd)"
cd /tmp
export EMBARCH_DESK_INTERNAL=1
if [ -d "$HOME/.claude-personal" ]; then export CLAUDE_CONFIG_DIR="$HOME/.claude-personal"; fi
exec claude -p --model sonnet --input-format stream-json --output-format stream-json --include-partial-messages --verbose \
  --tools "" --strict-mcp-config --setting-sources "" --no-session-persistence --max-thinking-tokens 0 \
  --system-prompt "$(cat "$here/prompt.txt" "$here/terms.txt")"
