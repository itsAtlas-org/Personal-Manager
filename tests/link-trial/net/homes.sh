#!/usr/bin/env bash
# SPDX-FileCopyrightText: 2026 Bobby Yu
# SPDX-License-Identifier: AGPL-3.0-or-later
#
# Two homes and the internet between them, on one Linux computer (needs root, iproute2, iptables):
#
#   computer A 192.168.1.2 -- router A 203.0.113.10 --+-- router B 203.0.113.20 -- computer B 192.168.2.2
#                                                     |
#                                      relay and STUN 203.0.113.1
#
#   homes.sh up <name> home|strict|mixed   home: a usual router. strict: one that gives out another door
#                                          for each place it talks to, as some providers do. mixed: one of
#                                          each.
#   homes.sh in <name> a|b|srv <command>   runs a command there
#   homes.sh cut <name> / mend <name>      stops and restores everything that goes straight from home to
#                                          home; the relay stays within reach
#   homes.sh down <name>
set -euo pipefail
what=$1 n=$2
ns() { echo "$n-$1"; }
at() { ip netns exec "$(ns "$1")" "${@:2}"; }

join_up() { # <ns> <interface> <address>/24 <bridge>
  ip link add "$n$2" type veth peer name "$n$2p"
  ip link set "$n$2" netns "$(ns "$1")" name "$2"
  ip link set "$n$2p" netns "$(ns "$4")"
  at "$4" ip link set "$n$2p" master br0 up
  at "$1" ip addr add "$3" dev "$2"
  at "$1" ip link set "$2" up
}

case $what in
up)
  kind=$3
  for x in a b ra rb srv wan la lb; do
    ip netns add "$(ns $x)"
    at $x ip link set lo up
  done
  for x in wan la lb; do at $x ip link add br0 type bridge; at $x ip link set br0 up; done
  join_up srv s0 203.0.113.1/24 wan
  join_up ra wa 203.0.113.10/24 wan
  join_up rb wb 203.0.113.20/24 wan
  join_up ra ha 192.168.1.1/24 la
  join_up rb hb 192.168.2.1/24 lb
  join_up a e0 192.168.1.2/24 la
  join_up b e1 192.168.2.2/24 lb
  at a ip route add default via 192.168.1.1
  at b ip route add default via 192.168.2.1
  for r in a b; do
    at r$r sysctl -qw net.ipv4.ip_forward=1
    strict=""
    if [ "$kind" = strict ] || { [ "$kind" = mixed ] && [ $r = b ]; }; then strict=--random-fully; fi
    at r$r iptables -t nat -A POSTROUTING -o w$r -j MASQUERADE $strict
    # A home router ignores strangers. Refusing them instead would leave a mark in its table that turns
    # the next outgoing packet to another port.
    at r$r iptables -A INPUT -i w$r -j DROP
    at r$r iptables -P FORWARD DROP
    at r$r iptables -A FORWARD -i h$r -j ACCEPT
    at r$r iptables -A FORWARD -i w$r -m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT
  done
  ;;
in) exec ip netns exec "$(ns "$3")" "${@:4}" ;;
cut)
  at ra iptables -I FORWARD -d 203.0.113.20 -j DROP
  at ra iptables -I FORWARD -s 203.0.113.20 -j DROP
  ;;
mend)
  at ra iptables -D FORWARD -d 203.0.113.20 -j DROP
  at ra iptables -D FORWARD -s 203.0.113.20 -j DROP
  ;;
down) for x in a b ra rb srv wan la lb; do ip netns del "$(ns $x)" 2>/dev/null || true; done ;;
*) exit 2 ;;
esac
