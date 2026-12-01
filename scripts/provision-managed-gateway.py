#!/usr/bin/env python3
"""Install the access guard on a dedicated Linux WireGuard gateway."""
import argparse
import ipaddress
import json
import os
from pathlib import Path
import re
import subprocess

parser = argparse.ArgumentParser()
parser.add_argument("config", type=Path)
parser.add_argument("--wan", required=True, help="interface with the egress IPv4 pool")
parser.add_argument("--apply", action="store_true", help="apply on the dedicated Linux gateway")
options = parser.parse_args()
config = json.loads(options.config.read_text())
wg, active, wan = config["interface"], config["active_set"], options.wan
if not all(re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9_.-]{0,14}", name) for name in (wg, active, wan)):
    parser.error("invalid interface or set name")
if wg == wan:
    parser.error("WireGuard and WAN interfaces must differ")
slots = [(ipaddress.IPv4Address(s["address"]), ipaddress.IPv4Address(s["egress"])) for s in config["gateway"]["slots"]]
if not slots or len({a for a, _ in slots}) != len(slots) or len({b for _, b in slots}) != len(slots):
    parser.error("each subscription must have a unique source and public IPv4")
if not all(source.is_private and egress.is_global for source, egress in slots):
    parser.error("expected a private WireGuard source and public egress IPv4")
if not options.apply:
    print(f"Gateway {wg}, WAN {wan}: {len(slots)} distinct egress IPv4 slots")
    print("Use --apply on the dedicated gateway to install the forwarding guard.")
    raise SystemExit(0)

def run(*args, capture=False):
    return subprocess.run(args, check=True, capture_output=capture, text=True).stdout

if os.geteuid() != 0:
    parser.error("--apply requires root on the dedicated gateway")
if Path("/proc/sys/net/ipv4/ip_forward").read_text().strip() != "1":
    parser.error("enable IPv4 forwarding on the dedicated gateway")
run("wg", "show", wg, "public-key", capture=True)
if run("wg", "show", wg, "peers", capture=True).strip():
    parser.error("start with a dedicated WireGuard interface without pre-existing peers")
wan_addresses = json.loads(run("ip", "-j", "-4", "address", "show", "dev", wan, capture=True))
assigned = {addr["local"] for device in wan_addresses for addr in device.get("addr_info", ())}
if any(str(egress) not in assigned for _, egress in slots):
    parser.error("configure all public egress IPv4 addresses on the WAN interface first")

# Block all client forwarding before installing the limited permission chains.
run("iptables", "-I", "FORWARD", "1", "-i", wg, "-j", "DROP")
run("iptables", "-I", "FORWARD", "1", "-o", wg, "-j", "DROP")
run("iptables", "-I", "INPUT", "1", "-i", wg, "-j", "DROP")
for chain in ("INPUT", "FORWARD"):
    run("ip6tables", "-I", chain, "1", "-i", wg, "-j", "DROP")
run("ip6tables", "-I", "FORWARD", "1", "-o", wg, "-j", "DROP")
run("ipset", "create", active, "hash:ip", "family", "inet", "timeout", "45")
run("iptables", "-N", "LL_PEER_IN")
run("iptables", "-N", "LL_PEER_OUT")
run("iptables", "-N", "LL_PEER_WAN")
for network in ("0.0.0.0/8", "10.0.0.0/8", "100.64.0.0/10", "127.0.0.0/8", "169.254.0.0/16",
                "172.16.0.0/12", "192.168.0.0/16", "224.0.0.0/4", "240.0.0.0/4"):
    run("iptables", "-A", "LL_PEER_WAN", "-d", network, "-j", "DROP")
run("iptables", "-A", "LL_PEER_WAN", "-o", wan, "-j", "ACCEPT")
run("iptables", "-A", "LL_PEER_WAN", "-j", "DROP")
run("iptables", "-A", "LL_PEER_IN", "-m", "set", "--match-set", active, "src", "-j", "LL_PEER_WAN")
run("iptables", "-A", "LL_PEER_IN", "-j", "DROP")
run("iptables", "-A", "LL_PEER_OUT", "-i", wan, "-m", "set", "--match-set", active, "dst",
    "-m", "conntrack", "--ctstate", "ESTABLISHED,RELATED", "-j", "ACCEPT")
run("iptables", "-A", "LL_PEER_OUT", "-j", "DROP")
for source, egress in slots:
    run("iptables", "-t", "nat", "-I", "POSTROUTING", "1", "-o", wan, "-s", f"{source}/32", "-j", "SNAT", "--to-source", str(egress))
run("iptables", "-I", "FORWARD", "1", "-o", wg, "-j", "LL_PEER_OUT")
run("iptables", "-I", "FORWARD", "1", "-i", wg, "-j", "LL_PEER_IN")
print("Gateway ready. Client forwarding is closed until an access lease is issued.")
