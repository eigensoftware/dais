# shared helpers — sourced by `dais`. Not executable on its own.
DAIS_ROOT="${DAIS_ROOT:-$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")/.." && pwd)}"
expand(){ printf '%s' "${1/#\~/$HOME}"; }

# DAIS_HOME resolution:
#   1) $DAIS_HOME env
#   2) nearest ancestor containing dais.yaml or dais.db
#   3) inside DAIS_ROOT -> self-contained dev checkout
#   4) ~/.dais/config home=/path/to/workspace
#   5) fallback to DAIS_ROOT
if [ -z "${DAIS_HOME:-}" ]; then
  __d="$PWD"
  while [ -n "$__d" ] && [ "$__d" != "/" ]; do
    if [ -f "$__d/dais.yaml" ] || [ -f "$__d/dais.db" ]; then DAIS_HOME="$__d"; break; fi
    __d="$(dirname "$__d")"
  done
fi
if [ -z "${DAIS_HOME:-}" ]; then
  __rp="$(cd "$DAIS_ROOT" 2>/dev/null && pwd -P)"; __pp="$(pwd -P)"
  case "$__pp/" in "${__rp:-$DAIS_ROOT}"/*) DAIS_HOME="$DAIS_ROOT" ;; esac
fi
if [ -z "${DAIS_HOME:-}" ] && [ -f "$HOME/.dais/config" ]; then
  DAIS_HOME="$(sed -n 's/^home=//p' "$HOME/.dais/config" | head -1)"
fi
DAIS_HOME="${DAIS_HOME:-$DAIS_ROOT}"
DAIS_HOME="$(expand "$DAIS_HOME")"
export DAIS_ROOT DAIS_HOME
DB="$DAIS_HOME/dais.db"

need(){ command -v "$1" >/dev/null 2>&1 || { printf "dais: '%s' not found — %s\n" "$1" "${2:-install it and retry}" >&2; exit 127; }; }
need sqlite3 "install SQLite and retry"

db_init(){
  sqlite3 -cmd ".timeout 10000" "$DB" < "$DAIS_ROOT/harness/schema.sql"
  local m base
  for m in "$DAIS_ROOT"/harness/migrations/*.sql; do
    [ -e "$m" ] || continue
    base="$(basename "$m")"
    if [ -z "$(sqlite3 "$DB" "SELECT 1 FROM schema_version WHERE filename='$base';" 2>/dev/null)" ]; then
      if { echo "BEGIN;"; cat "$m"; echo "COMMIT;"; } | sqlite3 -bail -cmd ".timeout 10000" "$DB"; then
        sqlite3 "$DB" "INSERT INTO schema_version(filename) VALUES('$base');"
      fi
    fi
  done
}
db(){ [ -f "$DB" ] || db_init >/dev/null 2>&1; sqlite3 -cmd ".timeout 10000" "$DB" "$@"; }
has_blocked_on(){ [ -n "$(db "SELECT 1 FROM pragma_table_info('tasks') WHERE name='blocked_on';" 2>/dev/null)" ]; }
sqlesc(){ printf '%s' "${1:-}" | sed "s/'/''/g"; }

link_run_task(){
  case "${DAIS_RUN_ID:-}" in ''|*[!0-9]*) return 0;; esac
  db "INSERT INTO run_tasks(run_id,task_id,verb) VALUES($DAIS_RUN_ID,'$(sqlesc "$1")','$(sqlesc "${2:-touch}")');" 2>/dev/null || true
}

pcfg(){
  local f="$DAIS_HOME/projects/$1/project.yaml" k="$2"
  [ -f "$f" ] || return 0
  awk -v key="$k" '
    BEGIN { re = "^(" key "):" }
    !found && $0 ~ re {
      found = 1; v = $0; sub(re, "", v); sub(/^[ \t]*/, "", v)
      if (v ~ /^[|>][+-]?[ \t]*$/) { block = 1; next }
      sub(/[ \t]*#.*$/, "", v); print v; exit
    }
    found && block {
      if ($0 ~ /^[ \t]+[^ \t]/) { s = $0; sub(/^[ \t]+/, "", s); out = (out == "") ? s : out " " s; next }
      exit
    }
    END { if (block) print out }
  ' "$f" 2>/dev/null
}

machine_path(){
  local local_m="$DAIS_HOME/projects/$1/machine.json"
  [ -f "$local_m" ] && { printf '%s' "$local_m"; return 0; }
  local mach; mach="$(pcfg "$1" machine 2>/dev/null)"
  DAIS_MACH="$mach" python3 -c "import os,sys;sys.path.insert(0,'$DAIS_ROOT/harness');import machine as M;print(M.default_machine_path('$DAIS_ROOT', os.environ.get('DAIS_MACH') or None))" 2>/dev/null
}

repo_path(){
  local r base; r="$(pcfg "$1" repo)"
  [ -n "$r" ] || return 0
  case "$r" in
    /*) printf '%s' "$r" ;;
    "~"/*|"~") printf '%s' "$(expand "$r")" ;;
    *)
      base="${DAIS_AGENT_REPOS:-}"
      [ -z "$base" ] && base="$(expand "$(sed -n 's/^agent_repos:[[:space:]]*//p' "$DAIS_HOME/dais.yaml" 2>/dev/null | sed 's/[[:space:]]*#.*$//' | head -1)")"
      printf '%s/%s' "${base:-$(dirname "$DAIS_HOME")}" "$r" ;;
  esac
}

if [ -t 1 ] && [ -z "${NO_COLOR:-}" ]; then
  C0=$'\e[0m'; CB=$'\e[1m'; CD=$'\e[2m'
  CR=$'\e[31m'; CG=$'\e[32m'; CY=$'\e[33m'; CBL=$'\e[34m'; CM=$'\e[35m'; CC=$'\e[36m'; CW=$'\e[97m'
else
  C0=''; CB=''; CD=''; CR=''; CG=''; CY=''; CBL=''; CM=''; CC=''; CW=''
fi
