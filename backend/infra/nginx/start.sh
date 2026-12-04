#!/bin/sh
set -eu
pool=/tmp/cha-upstreams.conf
refresh() {
  ready=""
  live=""
  for host in api-1 api-2; do
    if wget -q -T 2 -O /dev/null "http://$host:3000/healthz"; then
      live="$live $host"
      if wget -q -T 2 -O /dev/null "http://$host:3000/readyz"; then ready="$ready $host"; fi
    fi
  done
  {
    emit_pool ready_apis "$ready"
    emit_pool read_apis "${ready:-$live}"
    emit_sticky_pool self_heal_api "${ready:-$live}"
  } > "$pool.next"
  if ! cmp -s "$pool.next" "$pool"; then
    mv "$pool.next" "$pool"
    if [ -f /var/run/nginx.pid ]; then nginx -s reload; fi
  fi
}
emit_pool() {
  echo "upstream $1 {"
  if [ -z "$2" ]; then
    echo "server 127.0.0.1:1;"
  else
    for host in $2; do echo "server $host:3000 max_fails=1 fail_timeout=3s;"; done
    echo "keepalive 64;"
  fi
  echo "}"
}
emit_sticky_pool() {
  echo "upstream $1 {"
  if [ -z "$2" ]; then
    echo "server 127.0.0.1:1;"
  else
    first=1
    for host in $2; do
      if [ "$first" -eq 1 ]; then
        echo "server $host:3000 max_fails=1 fail_timeout=3s;"
        first=0
      else
        echo "server $host:3000 backup max_fails=1 fail_timeout=3s;"
      fi
    done
    echo "keepalive 32;"
  fi
  echo "}"
}
refresh
(while sleep 3; do refresh; done) &
exec nginx -g 'daemon off;'
