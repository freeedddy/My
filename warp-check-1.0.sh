#!/usr/bin/env bash
#
# warp-check.sh — полноценная проверка туннельных настроек Cloudflare WARP.
#
# Проверяются все VPN-режимы (warp, warp+doh, warp+dot, tunnel_only),
# протоколы (MASQUE, WireGuard) и варианты MASQUE (h3-with-h2-fallback,
# h3-only, h2-only). Для каждой комбинации:
#   1) применяются настройки через warp-cli;
#   2) ожидается Connected (до --connect-timeout секунд);
#   3) выполняется N проб curl с таймаутом --probe-timeout секунд
#      (по умолчанию 3 × 1s) к https://1.1.1.1/cdn-cgi/trace.
#
# По умолчанию endpoint'ы не перебираются. Флаг -e/--endpoints включает
# проверку рабочих endpoint'ов (через warpscout или --endpoint-list) и
# прогон всех настроек по каждому из них. В интерактивном режиме без -e
# скрипт задаст вопрос [y/N] (ответ по умолчанию — нет).
#
# Все исходные настройки WARP и состояние подключения восстанавливаются
# при выходе, в том числе по Ctrl+C.

set -u
set -o pipefail

VERSION="1.0"

PROBE_ATTEMPTS=3
PROBE_TIMEOUT=1
CONNECT_TIMEOUT=15
POLL_INTERVAL=0.5
MAX_ENDPOINTS=3
ENDPOINTS=false
PROMPT_ENDPOINTS=true
FORCE=false
DRY_RUN=false
WARPSCOUT_PROTO="awg"
WARPSCOUT_ACCOUNT=""
ENDPOINT_LIST_FILE=""
WARPSCOUT_BIN=""

MODES=(warp warp+doh warp+dot tunnel_only)
PROTOCOLS=(MASQUE WireGuard)
MASQUE_OPTS=(h3-with-h2-fallback h3-only h2-only)

TRACE_URL="https://1.1.1.1/cdn-cgi/trace"
TMP_DIR=""
RESULTS_FILE=""
MODIFIED=false
RESTORED=false

ORIG_MODE_DISPLAY=""
ORIG_MODE_CLI=""
ORIG_PROTOCOL=""
ORIG_MASQUE=""
ORIG_MASQUE_SET=false
ORIG_ENDPOINT=""
ORIG_WAS_CONNECTED=false

DEFAULT_ENDPOINTS=(
  "162.159.192.1:2408"
  "162.159.192.1:443"
  "162.159.192.45:2408"
  "162.159.192.77:2408"
  "162.159.193.10:2408"
  "162.159.193.1:2408"
  "162.159.195.1:2408"
  "162.159.204.1:2408"
  "162.159.198.2:443"
  "162.159.192.2:443"
  "162.159.192.45:500"
  "162.159.192.45:1701"
  "162.159.192.45:4500"
  "162.159.192.77:500"
  "162.159.192.77:1701"
  "162.159.192.77:4500"
  "188.114.96.1:2408"
  "188.114.97.1:2408"
  "188.114.98.1:2408"
  "188.114.99.1:2408"
)

if [[ -t 1 ]]; then
  C_GREEN=$'\033[32m'
  C_RED=$'\033[31m'
  C_YELLOW=$'\033[33m'
  C_CYAN=$'\033[36m'
  C_BOLD=$'\033[1m'
  C_RESET=$'\033[0m'
else
  C_GREEN=""; C_RED=""; C_YELLOW=""; C_CYAN=""; C_BOLD=""; C_RESET=""
fi

die() { printf '%sОшибка:%s %s\n' "$C_RED" "$C_RESET" "$*" >&2; exit 1; }
info() { printf '%s\n' "$*"; }
section() { printf '\n%s=== %s ===%s\n' "$C_BOLD" "$*" "$C_RESET"; }

usage() {
  cat <<'EOF'
Использование: warp-check.sh [опции]

Основные опции:
  -e, --endpoints          Проверить рабочие endpoint'ы и прогнать по ним
                           все настройки (по умолчанию false; в интерактивном
                           терминале без -e будет задан вопрос [y/N])
      --no-endpoints       Отключить проверку endpoint'ов и вопрос о ней
  -a, --attempts N         Число проб на одну конфигурацию (по умолчанию 3)
  -t, --probe-timeout SEC  Таймаут одной пробы, сек (по умолчанию 1)
  -c, --connect-timeout S  Ожидание статуса Connected, сек (по умолчанию 15)
  -f, --force              Не завершаться при активном другом VPN
  -n, --dry-run            Только показать план, ничего не менять
  -h, --help               Эта справка
      --version            Версия скрипта

Фильтры (можно перечислить через запятую или пробел):
      --modes LIST         Режимы (по умолчанию: warp,warp+doh,warp+dot,tunnel_only)
      --protocols LIST     Протоколы (по умолчанию: MASQUE,WireGuard)
      --masque LIST        Варианты MASQUE (по умолчанию: h3-with-h2-fallback,
                           h3-only,h2-only)

Проверка endpoint'ов (используется только с -e/--endpoints или после ответа y):
  -l, --endpoint-list FILE  Файл со списком endpoint'ов ip:port (по одному в строке)
      --max-endpoints N     Сколько endpoint'ов максимум прогнать (по умолчанию 3)
      --warpscout-account F Аккаунт warpscout (по умолчанию ищется
                            ./warpscout-account.json и ~/warp-amnezia/warpscout-account.json)
      --warpscout-proto P   Протокол сканирования warpscout: awg или wg
                            (по умолчанию awg; awg устойчивее к DPI, wg — обычный WireGuard)

Пояснения:
  * Проверяются VPN-режимы WARP. Режимы doh/dot (только DNS) и proxy
    (локальный SOCKS) не являются WARP-туннелем и пропускаются.
  * Для каждой комбинации выполняется N проб по N секунд; успех — все пробы
    вернули warp=on и статус Connected.
  * Перед запуском отключите AmneziaVPN/Happ и другие VPN: скрипт проверяет
    наличие интерфейсов amn*, tun*, wg* и откажется работать без --force.
  * Исходные mode/protocol/MASQUE/endpoint и факт подключения WARP
    восстанавливаются при выходе (включая Ctrl+C).
EOF
}

mode_to_cli() {
  case "$1" in
    Warp)                  echo "warp" ;;
    DnsOverHttps)          echo "doh" ;;
    WarpWithDnsOverHttps)  echo "warp+doh" ;;
    DnsOverTls)            echo "dot" ;;
    WarpWithDnsOverTls)    echo "warp+dot" ;;
    Proxy)                 echo "proxy" ;;
    TunnelOnly)            echo "tunnel_only" ;;
    *)                     echo "" ;;
  esac
}

mode_display() {
  case "$1" in
    warp)        echo "Warp" ;;
    doh)         echo "DnsOverHttps" ;;
    warp+doh)    echo "WarpWithDnsOverHttps" ;;
    dot)         echo "DnsOverTls" ;;
    warp+dot)    echo "WarpWithDnsOverTls" ;;
    proxy)       echo "Proxy" ;;
    tunnel_only) echo "TunnelOnly" ;;
    *)           echo "$1" ;;
  esac
}

is_uint() { [[ "$1" =~ ^[0-9]+$ ]]; }

get_setting() {
  local key="$1"
  warp-cli settings list 2>/dev/null |
    awk -F'\t' -v key="$key" '$2 ~ "^" key ": " {sub("^" key ": ", "", $2); print $2; exit}'
}

label_endpoint() { [[ -n "$1" ]] && printf '%s' "$1" || printf 'default'; }

status_line() {
  warp-cli status 2>&1 | head -n 2 | tr '\n' ' ' | cut -c1-240
}

wait_connected() {
  local deadline=$(( $(date +%s) + CONNECT_TIMEOUT ))
  local st
  while (( $(date +%s) <= deadline )); do
    st=$(warp-cli status 2>&1 || true)
    if grep -q '^Status update: Connected' <<<"$st"; then
      return 0
    fi
    if grep -q '^Status update: Unable' <<<"$st"; then
      return 1
    fi
    sleep "$POLL_INTERVAL"
  done
  return 1
}

wait_disconnected() {
  local deadline=$(( $(date +%s) + 5 ))
  local st
  while (( $(date +%s) <= deadline )); do
    st=$(warp-cli status 2>&1 || true)
    if ! grep -q '^Status update: Connected' <<<"$st" && ! grep -q '^Status update: Connecting' <<<"$st"; then
      return 0
    fi
    sleep 0.2
  done
  return 1
}

probe_once() {
  local out="$TMP_DIR/probe.out" tim="$TMP_DIR/probe.time"
  : > "$out"; : > "$tim"
  local t0 t1 rc dur warp ip colo loc
  t0=$(date +%s%3N)
  curl -sS --max-time "$PROBE_TIMEOUT" -o "$out" -w '%{time_total}' "$TRACE_URL" > "$tim" 2>/dev/null
  rc=$?
  t1=$(date +%s%3N)
  dur=$(cat "$tim" 2>/dev/null || true)
  warp=$(awk -F= '$1=="warp"{print $2; exit}' "$out" 2>/dev/null || true)
  ip=$(awk -F= '$1=="ip"{print $2; exit}' "$out" 2>/dev/null || true)
  colo=$(awk -F= '$1=="colo"{print $2; exit}' "$out" 2>/dev/null || true)
  loc=$(awk -F= '$1=="loc"{print $2; exit}' "$out" 2>/dev/null || true)
  if [[ $rc -eq 0 && "$warp" == "on" ]]; then
    printf 'OK|0|%s|%s|%s|%s|%s\n' "${dur:-?}" "$warp" "$ip" "$colo" "$loc"
  else
    printf 'FAIL|%s|%s|%s|%s|%s|%s\n' "$rc" "${dur:-?}" "${warp:-?}" "${ip:-?}" "${colo:-?}" "${loc:-?}"
  fi
}

record_result() {
  printf '%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\n' \
    "$1" "$2" "$3" "$4" "$5" "$6" "$7" "$8" >> "$RESULTS_FILE"
}

apply_profile() {
  local mode="$1" proto="$2" masque="$3" endpoint="$4"

  warp-cli disconnect >/dev/null 2>&1 || true
  wait_disconnected >/dev/null 2>&1 || true
  sleep 0.1

  warp-cli mode "$mode" >/dev/null 2>&1 || return 1
  warp-cli tunnel protocol set "$proto" >/dev/null 2>&1 || return 1

  if [[ "$proto" == "MASQUE" ]]; then
    warp-cli tunnel masque-options set "$masque" >/dev/null 2>&1 || return 1
  else
    warp-cli tunnel masque-options reset >/dev/null 2>&1 || true
  fi

  if [[ -n "$endpoint" ]]; then
    warp-cli tunnel endpoint set "$endpoint" >/dev/null 2>&1 || return 1
  else
    warp-cli tunnel endpoint reset >/dev/null 2>&1 || return 1
  fi

  return 0
}

test_profile() {
  local index="$1" total="$2" mode="$3" proto="$4" masque="$5" endpoint="$6"
  local ep_label; ep_label=$(label_endpoint "$endpoint")
  local masque_label="${masque:-—}"
  local t0 t1 connect_ms connect_ok=false

  MODIFIED=true
  printf '\n%s[%d/%d]%s mode=%s protocol=%s masque=%s endpoint=%s\n' \
    "$C_CYAN" "$index" "$total" "$C_RESET" "$mode" "$proto" "$masque_label" "$ep_label"

  t0=$(date +%s%3N)
  if ! apply_profile "$mode" "$proto" "$masque" "$endpoint"; then
    t1=$(date +%s%3N)
    connect_ms=$(( t1 - t0 ))
    printf '  %sОШИБКА применения настроек%s\n' "$C_RED" "$C_RESET"
    record_result "$mode" "$proto" "$masque_label" "$ep_label" "ERROR" "$connect_ms" 0 "$PROBE_ATTEMPTS"
    warp-cli disconnect >/dev/null 2>&1 || true
    return
  fi

  warp-cli connect >/dev/null 2>&1 || true
  if wait_connected; then
    connect_ok=true
  fi
  t1=$(date +%s%3N)
  connect_ms=$(( t1 - t0 ))
  local stat; stat=$(status_line)

  if $connect_ok; then
    printf '  %sПодключение: OK%s (%d ms)\n' "$C_GREEN" "$C_RESET" "$connect_ms"
    printf '  Пробы: %s × %ss\n' "$PROBE_ATTEMPTS" "$PROBE_TIMEOUT"
    sleep 0.5
    local ok=0 i pst prc pdur pwarp pip pcolo ploc result
    for ((i=1; i<=PROBE_ATTEMPTS; i++)); do
      IFS='|' read -r pst prc pdur pwarp pip pcolo ploc <<<"$(probe_once)"
      if [[ "$pst" == "OK" ]]; then
        ok=$((ok+1))
        printf '    %d: %sOK%s %ss warp=%s ip=%s colo=%s loc=%s\n' \
          "$i" "$C_GREEN" "$C_RESET" "$pdur" "$pwarp" "$pip" "$pcolo" "$ploc"
      else
        printf '    %d: %sFAIL%s curl_rc=%s time=%ss warp=%s\n' \
          "$i" "$C_RED" "$C_RESET" "$prc" "$pdur" "${pwarp:-?}"
      fi
    done
    if (( ok == PROBE_ATTEMPTS )); then
      result="OK"
      printf '  Итог: %sOK%s (%d/%d)\n' "$C_GREEN" "$C_RESET" "$ok" "$PROBE_ATTEMPTS"
    elif (( ok > 0 )); then
      result="PARTIAL"
      printf '  Итог: %sPARTIAL%s (%d/%d)\n' "$C_YELLOW" "$C_RESET" "$ok" "$PROBE_ATTEMPTS"
    else
      result="FAIL"
      printf '  Итог: %sFAIL%s (%d/%d)\n' "$C_RED" "$C_RESET" "$ok" "$PROBE_ATTEMPTS"
    fi
    record_result "$mode" "$proto" "$masque_label" "$ep_label" "$result" "$connect_ms" "$ok" "$PROBE_ATTEMPTS"
  else
    printf '  %sПодключение: FAIL%s (%d ms; ждали %ss)\n' "$C_RED" "$C_RESET" "$connect_ms" "$CONNECT_TIMEOUT"
    printf '  Статус: %s\n' "$stat"
    printf '  Пробы: 0/%s (не выполнялись, туннель не поднялся)\n' "$PROBE_ATTEMPTS"
    record_result "$mode" "$proto" "$masque_label" "$ep_label" "FAIL" "$connect_ms" 0 "$PROBE_ATTEMPTS"
  fi

  warp-cli disconnect >/dev/null 2>&1 || true
  wait_disconnected >/dev/null 2>&1 || true
}

build_profiles() {
  PROFILES=()
  local m p q
  for m in "${MODES[@]}"; do
    for p in "${PROTOCOLS[@]}"; do
      if [[ "$p" == "MASQUE" ]]; then
        for q in "${MASQUE_OPTS[@]}"; do
          PROFILES+=("$m|$p|$q")
        done
      else
        PROFILES+=("$m|$p|")
      fi
    done
  done
}

print_profiles() {
  local i=0 ep
  for ep in "${PROFILES[@]}"; do
    i=$((i+1))
    printf '  %2d) %s\n' "$i" "$ep"
  done
}

snapshot_warp() {
  local settings
  settings=$(warp-cli settings list 2>/dev/null) || die "не удалось прочитать настройки WARP через warp-cli"

  ORIG_MODE_DISPLAY=$(awk -F'\t' '$2 ~ /^Mode: / {sub(/^Mode: /,"",$2); print $2; exit}' <<<"$settings")
  ORIG_MODE_CLI=$(mode_to_cli "$ORIG_MODE_DISPLAY")

  ORIG_PROTOCOL=$(awk -F'\t' '$2 ~ /^WARP tunnel protocol: / {sub(/^WARP tunnel protocol: /,"",$2); print $2; exit}' <<<"$settings")
  ORIG_ENDPOINT=$(awk -F'\t' '$2 ~ /^Override WARP endpoint: / {sub(/^Override WARP endpoint: /,"",$2); print $2; exit}' <<<"$settings")

  local mline mhttp
  mline=$(grep -m1 'MASQUE Protocol Settings:' <<<"$settings" || true)
  ORIG_MASQUE=""
  ORIG_MASQUE_SET=false
  if [[ -n "$mline" && "$mline" != *"(not set)"* ]]; then
    ORIG_MASQUE_SET=true
    mhttp=$(grep -m1 'HTTP Version:' <<<"$settings" | sed 's/.*HTTP Version: //')
    case "$mhttp" in
      *"HTTP/3 with HTTP/2 fallback"*) ORIG_MASQUE="h3-with-h2-fallback" ;;
      *"HTTP/2"*)                     ORIG_MASQUE="h2-only" ;;
      *"HTTP/3"*)                     ORIG_MASQUE="h3-only" ;;
      *)                              ORIG_MASQUE="h3-with-h2-fallback" ;;
    esac
  fi

  if warp-cli status 2>/dev/null | grep -q '^Status update: Connected'; then
    ORIG_WAS_CONNECTED=true
  else
    ORIG_WAS_CONNECTED=false
  fi
}

restore_warp_settings() {
  if [[ -n "$ORIG_MODE_CLI" ]]; then
    warp-cli mode "$ORIG_MODE_CLI" >/dev/null 2>&1 || true
  fi
  if [[ -n "$ORIG_PROTOCOL" ]]; then
    warp-cli tunnel protocol set "$ORIG_PROTOCOL" >/dev/null 2>&1 || true
  fi
  if [[ "$ORIG_MASQUE_SET" == "true" ]]; then
    warp-cli tunnel masque-options set "$ORIG_MASQUE" >/dev/null 2>&1 || true
  else
    warp-cli tunnel masque-options reset >/dev/null 2>&1 || true
  fi
  if [[ -n "$ORIG_ENDPOINT" ]]; then
    warp-cli tunnel endpoint set "$ORIG_ENDPOINT" >/dev/null 2>&1 || true
  else
    warp-cli tunnel endpoint reset >/dev/null 2>&1 || true
  fi
}

restore_original() {
  if [[ "$MODIFIED" != "true" || "$RESTORED" == "true" ]]; then
    return
  fi
  section "Восстановление настроек WARP"
  warp-cli disconnect >/dev/null 2>&1 || true
  wait_disconnected >/dev/null 2>&1 || true
  restore_warp_settings
  printf '  mode=%s protocol=%s masque=%s endpoint=%s\n' \
    "${ORIG_MODE_DISPLAY:-?}" "${ORIG_PROTOCOL:-?}" \
    "${ORIG_MASQUE:-default}" "$(label_endpoint "$ORIG_ENDPOINT")"
  if $ORIG_WAS_CONNECTED; then
    printf '  WARP был подключён до теста — переподключаю...\n'
    warp-cli connect >/dev/null 2>&1 || true
    if wait_connected; then
      printf '  %sWARP снова подключён%s\n' "$C_GREEN" "$C_RESET"
    else
      printf '  %sWARP не удалось переподключить%s\n' "$C_YELLOW" "$C_RESET"
    fi
  fi
  RESTORED=true
}

cleanup() {
  local rc=$?
  trap - EXIT INT TERM
  restore_original
  if [[ -n "$TMP_DIR" && -d "$TMP_DIR" ]]; then
    rm -rf -- "$TMP_DIR"
  fi
  exit "$rc"
}

check_commands() {
  local c
  for c in warp-cli curl ip awk sed grep date mktemp head tail tr cut sort wc; do
    command -v "$c" >/dev/null 2>&1 || die "не найдена команда: $c"
  done
}

detect_conflicts() {
  local names
  names=$(ip -o link show up 2>/dev/null |
    awk -F': ' '{print $2}' |
    cut -d@ -f1 |
    grep -E '^(amn|tun|wg|ppp|tailscale|zt|mullvad|nordlynx|proton)[0-9]*$' || true)
  if [[ -n "$names" ]]; then
    printf '%sОбнаружены активные VPN-интерфейсы:%s %s\n' \
      "$C_YELLOW" "$C_RESET" "$(tr '\n' ' ' <<<"$names")" >&2
    if $FORCE; then
      printf 'Продолжаю, так как указан --force; результаты могут быть искажены.\n' >&2
    else
      die "отключите AmneziaVPN/Happ/другие VPN перед проверкой (или добавьте --force)"
    fi
  fi
}

find_warpscout() {
  if [[ -n "$WARPSCOUT_BIN" && -x "$WARPSCOUT_BIN" ]]; then
    printf '%s\n' "$WARPSCOUT_BIN"; return 0
  fi
  if [[ -x "$HOME/.local/bin/warpscout" ]]; then
    printf '%s\n' "$HOME/.local/bin/warpscout"; return 0
  fi
  if command -v warpscout >/dev/null 2>&1; then
    command -v warpscout; return 0
  fi
  return 1
}

find_warpscout_account() {
  local f
  if [[ -n "$WARPSCOUT_ACCOUNT" ]]; then
    [[ -f "$WARPSCOUT_ACCOUNT" ]] && printf '%s\n' "$WARPSCOUT_ACCOUNT" && return 0
    return 1
  fi
  for f in "$PWD/warpscout-account.json" \
           "$HOME/warp-amnezia/warpscout-account.json" \
           "$HOME/.config/warpscout/account.json"; do
    if [[ -f "$f" ]]; then
      printf '%s\n' "$f"; return 0
    fi
  done
  return 1
}

collect_endpoints() {
  local out="$TMP_DIR/endpoints.txt"
  local ws acct
  : > "$out"

  if [[ -n "$ENDPOINT_LIST_FILE" ]]; then
    [[ -r "$ENDPOINT_LIST_FILE" ]] || die "не читается файл endpoint'ов: $ENDPOINT_LIST_FILE"
    grep -vE '^[[:space:]]*(#|$)' "$ENDPOINT_LIST_FILE" | tr -d '\r' > "$out" || true
    info "Источник endpoint'ов: файл $ENDPOINT_LIST_FILE"
  elif ws=$(find_warpscout) && acct=$(find_warpscout_account); then
    info "Ищу рабочие endpoint'ы через warpscout (proto=$WARPSCOUT_PROTO). Это может занять несколько минут..."
    local -a args=(scan -p "$WARPSCOUT_PROTO" -P -json -no-report -a "$acct" -exclude-node DME)
    if [[ "$WARPSCOUT_PROTO" == awg* ]]; then
      args+=(-gen-i1 quic)
    fi
    if "$ws" "${args[@]}" > "$TMP_DIR/ws.json" 2> "$TMP_DIR/ws.err"; then
      if command -v python3 >/dev/null 2>&1; then
        python3 - "$TMP_DIR/ws.json" > "$out" <<'PY'
import json, sys
try:
    data = json.load(open(sys.argv[1], encoding="utf-8"))
except Exception:
    sys.exit(0)
working = data.get("working") or []
working.sort(key=lambda x: (x.get("loss_pct") if x.get("loss_pct") is not None else 100,
                            x.get("tun_ping_ms") if x.get("tun_ping_ms") is not None else 1e9,
                            x.get("ping_ms") if x.get("ping_ms") is not None else 1e9))
for item in working:
    ep = item.get("endpoint")
    if ep:
        print(ep)
PY
      else
        grep -o '"endpoint": *"[^"]*"' "$TMP_DIR/ws.json" | sed -E 's/.*"endpoint": *"([^"]*)"/\1/' > "$out" || true
      fi
      if [[ ! -s "$out" ]]; then
        info "warpscout не нашёл рабочих endpoint'ов — использую встроенный список."
      else
        info "warpscout нашёл $(wc -l < "$out") endpoint'ов (для proto=$WARPSCOUT_PROTO)."
      fi
    else
      printf '%swarpscout завершился с ошибкой, беру встроенный список.%s\n' "$C_YELLOW" "$C_RESET"
      tail -n 3 "$TMP_DIR/ws.err" 2>/dev/null || true
    fi
  else
    info "warpscout или его аккаунт не найдены — использую встроенный список endpoint'ов."
  fi

  if [[ ! -s "$out" ]]; then
    printf '%s\n' "${DEFAULT_ENDPOINTS[@]}" > "$out"
  fi

  local tmp="$TMP_DIR/endpoints.clean"
  grep -E '^[^[:space:]]+:[0-9]+$' "$out" | awk '!seen[$0]++' | head -n "$MAX_ENDPOINTS" > "$tmp" || true
  mv "$tmp" "$out"
  cat "$out"
}

print_summary() {
  section "Сводка"
  if [[ ! -s "$RESULTS_FILE" ]]; then
    info "Нет результатов."
    return
  fi

  printf '%-9s %-9s %-22s %-24s %-8s %-7s\n' \
    "MODE" "PROTO" "MASQUE" "ENDPOINT" "CONNECT" "PROBES"
  awk -F'\t' '{
    printf "%-9s %-9s %-22s %-24s %-8s %d/%d\n", $1, $2, $3, $4, $5, $7, $8
  }' "$RESULTS_FILE"

  local good
  good=$(awk -F'\t' '$5=="OK" && $7==$8' "$RESULTS_FILE" | wc -l)
  printf '\nУспешных комбинаций: %s из %s (статус OK и все пробы warp=on).\n' \
    "$good" "$(wc -l < "$RESULTS_FILE")"

  if (( good > 0 )); then
    printf '\n%sРабочие конфигурации:%s\n' "$C_GREEN" "$C_RESET"
    awk -F'\t' '$5=="OK" && $7==$8 {printf "  %s / %s / %s / %s\n", $1, $2, $3, $4}' "$RESULTS_FILE"
    printf "\n%sРабочие endpoint'ы:%s\n" "$C_GREEN" "$C_RESET"
    awk -F'\t' '$5=="OK" && $7==$8 {print $4}' "$RESULTS_FILE" | sort -u | sed 's/^/  /'
  else
    printf '\n%sРабочих комбинаций нет.%s\n' "$C_YELLOW" "$C_RESET"
  fi
}

# --- разбор аргументов -----------------------------------------------------

while (( $# > 0 )); do
  case "$1" in
    -e|--endpoints)
      ENDPOINTS=true
      PROMPT_ENDPOINTS=false
      ;;
    --endpoints=*)
      case "${1#*=}" in
        1|true|yes|on)  ENDPOINTS=true ;;
        0|false|no|off) ENDPOINTS=false ;;
        *) die "--endpoints: ожидается true или false" ;;
      esac
      PROMPT_ENDPOINTS=false
      ;;
    --no-endpoints)
      ENDPOINTS=false
      PROMPT_ENDPOINTS=false
      ;;
    -a|--attempts)
      [[ $# -ge 2 ]] || die "для $1 нужно число"
      is_uint "$2" || die "$1: ожидается целое число"
      PROBE_ATTEMPTS="$2"; shift
      ;;
    -t|--probe-timeout)
      [[ $# -ge 2 ]] || die "для $1 нужно число"
      is_uint "$2" || die "$1: ожидается целое число секунд"
      PROBE_TIMEOUT="$2"; shift
      ;;
    -c|--connect-timeout)
      [[ $# -ge 2 ]] || die "для $1 нужно число"
      is_uint "$2" || die "$1: ожидается целое число секунд"
      CONNECT_TIMEOUT="$2"; shift
      ;;
    -l|--endpoint-list)
      [[ $# -ge 2 ]] || die "для $1 нужен файл"
      ENDPOINT_LIST_FILE="$2"; shift
      ;;
    --max-endpoints)
      [[ $# -ge 2 ]] || die "для $1 нужно число"
      is_uint "$2" || die "$1: ожидается целое число"
      MAX_ENDPOINTS="$2"; shift
      ;;
    --warpscout-account)
      [[ $# -ge 2 ]] || die "для $1 нужен файл"
      WARPSCOUT_ACCOUNT="$2"; shift
      ;;
    --warpscout-proto)
      [[ $# -ge 2 ]] || die "для $1 нужно значение"
      WARPSCOUT_PROTO="${2,,}"; shift
      ;;
    --modes)
      [[ $# -ge 2 ]] || die "для $1 нужен список"
      read -r -a MODES <<<"${2//,/ }"; shift
      ;;
    --protocols)
      [[ $# -ge 2 ]] || die "для $1 нужен список"
      read -r -a PROTOCOLS <<<"${2//,/ }"; shift
      ;;
    --masque)
      [[ $# -ge 2 ]] || die "для $1 нужен список"
      read -r -a MASQUE_OPTS <<<"${2//,/ }"; shift
      ;;
    -f|--force) FORCE=true ;;
    -n|--dry-run) DRY_RUN=true ;;
    -h|--help) usage; exit 0 ;;
    --version) printf '%s\n' "$VERSION"; exit 0 ;;
    *) die "неизвестный аргумент: $1 (см. --help)" ;;
  esac
  shift
done

check_commands

# Валидация и нормализация значений.
(( PROBE_ATTEMPTS > 0 )) || die "--attempts должно быть > 0"
(( PROBE_TIMEOUT > 0 )) || die "--probe-timeout должно быть > 0"
(( CONNECT_TIMEOUT > 0 )) || die "--connect-timeout должно быть > 0"
(( MAX_ENDPOINTS > 0 )) || die "--max-endpoints должно быть > 0"

case "$WARPSCOUT_PROTO" in
  awg|awg31|wg) ;;
  *) die "--warpscout-proto: допустимо awg, awg31 или wg" ;;
esac

[[ ${#MODES[@]} -gt 0 ]] || die "список режимов пуст"
for m in "${MODES[@]}"; do
  case "$m" in
    warp|warp+doh|warp+dot|tunnel_only) ;;
    *) die "неподдерживаемый режим: $m (допустимы: warp, warp+doh, warp+dot, tunnel_only)" ;;
  esac
done
[[ ${#PROTOCOLS[@]} -gt 0 ]] || die "список протоколов пуст"
for i in "${!PROTOCOLS[@]}"; do
  p="${PROTOCOLS[$i]}"
  case "${p,,}" in
    masque) PROTOCOLS[$i]="MASQUE" ;;
    wireguard|wg) PROTOCOLS[$i]="WireGuard" ;;
    *) die "неподдерживаемый протокол: $p (допустимы: MASQUE, WireGuard)" ;;
  esac
done
[[ ${#MASQUE_OPTS[@]} -gt 0 ]] || die "список MASQUE-опций пуст"
for q in "${MASQUE_OPTS[@]}"; do
  case "$q" in
    h3-with-h2-fallback|h3-only|h2-only) ;;
    *) die "неподдерживаемая MASQUE-опция: $q (допустимы: h3-with-h2-fallback, h3-only, h2-only)" ;;
  esac
done

TMP_DIR=$(mktemp -d) || die "не удалось создать временный каталог"
RESULTS_FILE="$TMP_DIR/results.tsv"
: > "$RESULTS_FILE"
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

build_profiles

if $DRY_RUN; then
  info "warp-check $VERSION (dry-run, настройки не меняются)"
  info "Исходные параметры не читаются в dry-run."
  info "Режимы: ${MODES[*]}"
  info "Протоколы: ${PROTOCOLS[*]}"
  info "MASQUE: ${MASQUE_OPTS[*]}"
  info "Профилей: ${#PROFILES[@]}"
  info "Пробы: ${PROBE_ATTEMPTS} × ${PROBE_TIMEOUT}s; connect timeout: ${CONNECT_TIMEOUT}s"
  info "Endpoint-фаза: $( $ENDPOINTS && echo включена || echo выключена ) (флаг -e/--endpoints, по умолчанию false)"
  section "План"
  print_profiles
  exit 0
fi

detect_conflicts
snapshot_warp

info "warp-check $VERSION"
info "warp-cli: $(warp-cli --version 2>/dev/null | head -n 1)"
info "Сейчас у WARP: mode=${ORIG_MODE_DISPLAY:-?} protocol=${ORIG_PROTOCOL:-?} masque=${ORIG_MASQUE:-default} endpoint=$(label_endpoint "$ORIG_ENDPOINT") connected=$ORIG_WAS_CONNECTED"
info "Будут проверены: режимы [${MODES[*]}], протоколы [${PROTOCOLS[*]}], MASQUE [${MASQUE_OPTS[*]}]"
info "Профилей: ${#PROFILES[@]}; на профиль: ${PROBE_ATTEMPTS} пробы × ${PROBE_TIMEOUT}s; ожидание подключения ${CONNECT_TIMEOUT}s"

if ! $ENDPOINTS; then
  if $PROMPT_ENDPOINTS && [[ -t 0 ]]; then
    printf "\nПроверить рабочие endpoint'ы и прогнать по ним все настройки? [y/N] "
    read -r answer || true
    case "$answer" in
      y|Y|yes|YES|Yes) ENDPOINTS=true ;;
      *) ENDPOINTS=false ;;
    esac
  elif ! $PROMPT_ENDPOINTS; then
    info "Проверка endpoint'ов выключена."
  else
    info "Endpoint'ы не проверяются (по умолчанию false; включить: -e/--endpoints)."
  fi
fi

section "Проверка настроек на текущем endpoint'е"
info "Endpoint: $(label_endpoint "$ORIG_ENDPOINT")"
profile_index=0
for profile in "${PROFILES[@]}"; do
  IFS='|' read -r pmode pproto pmasque <<<"$profile"
  profile_index=$((profile_index + 1))
  test_profile "$profile_index" "${#PROFILES[@]}" "$pmode" "$pproto" "$pmasque" "$ORIG_ENDPOINT"
done

if $ENDPOINTS; then
  section "Проверка рабочих endpoint'ов"
  collect_endpoints
  if [[ ! -s "$TMP_DIR/endpoints.txt" ]]; then
    info "Список endpoint'ов пуст — endpoint-фаза пропущена."
  else
    endpoint_index=0
    endpoint_total=$(wc -l < "$TMP_DIR/endpoints.txt")
    while IFS= read -r endpoint; do
      endpoint_index=$((endpoint_index + 1))
      section "Endpoint ${endpoint_index}/${endpoint_total}: $endpoint"
      profile_index=0
      for profile in "${PROFILES[@]}"; do
        IFS='|' read -r pmode pproto pmasque <<<"$profile"
        profile_index=$((profile_index + 1))
        test_profile "$profile_index" "${#PROFILES[@]}" "$pmode" "$pproto" "$pmasque" "$endpoint"
      done
    done < "$TMP_DIR/endpoints.txt"
  fi
fi

print_summary

if (( $(awk -F'\t' '$5=="OK" && $7==$8' "$RESULTS_FILE" | wc -l) == 0 )); then
  info ""
  info "Ни одна комбинация не подняла WARP. Это не ошибка скрипта: проверьте, что не активны"
  info "другие VPN, сеть не блокирует WARP/QUIC, и попробуйте -e/--endpoints с рабочими endpoint'ами."
fi

restore_original
info "Проверка завершена."
