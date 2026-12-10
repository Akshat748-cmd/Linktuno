import { BlockList, isIP } from 'node:net';

const blocked = new BlockList();

// IPv4: private, loopback, link-local (incl. cloud metadata 169.254.169.254), CGNAT, reserved, multicast.
const V4: Array<[string, number]> = [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
];
for (const [net, prefix] of V4) blocked.addSubnet(net, prefix, 'ipv4');

// IPv6: unspecified, loopback, unique-local, link-local, multicast, documentation,
// IPv4-mapped (never legitimately returned by DNS), NAT64, 6to4, Teredo, discard.
const V6: Array<[string, number]> = [
  ['::', 128],
  ['::1', 128],
  ['64:ff9b::', 96],
  ['100::', 64],
  ['2001::', 32],
  ['2001:db8::', 32],
  ['2002::', 16],
  ['fc00::', 7],
  ['fe80::', 10],
  ['ff00::', 8],
];
for (const [net, prefix] of V6) blocked.addSubnet(net, prefix, 'ipv6');

/** True when the address must never be contacted from our infrastructure. Unparseable input is blocked. */
export function isBlockedIp(address: string): boolean {
  const family = isIP(address);
  if (family === 0) return true;
  if (family === 4) return blocked.check(address, 'ipv4');
  // IPv4-mapped IPv6 (::ffff:a.b.c.d) is never a legitimate DNS answer. Block all of it.
  // (BlockList can't express this: it would also match every plain IPv4 address.)
  let normalised: string;
  try {
    normalised = new URL(`http://[${address}]/`).hostname;
  } catch {
    return true; // e.g. zone ids like fe80::1%eth0
  }
  if (normalised.startsWith('[::ffff:')) return true;
  return blocked.check(address, 'ipv6');
}
