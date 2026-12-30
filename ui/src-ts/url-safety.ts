// SPDX-License-Identifier: Apache-2.0
// Shared public-HTTPS host and IPv4/IPv6 SSRF safety checks reused by probe.ts and quests.ts.
// Zero DOM, network, or Node built-in dependencies.

import { isBlockedPrcHost } from '@colorado-startups/character-kit/registry';

export function isBlockedIpv4Tuple(o0: number, o1: number, o2: number, o3: number): boolean {
  if ([o0, o1, o2, o3].some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return true;
  }
  return (
    o0 === 0 ||
    o0 === 10 ||
    o0 === 127 ||
    o0 >= 224 ||
    (o0 === 100 && o1 >= 64 && o1 <= 127) ||
    (o0 === 169 && o1 === 254) ||
    (o0 === 172 && o1 >= 16 && o1 <= 31) ||
    (o0 === 192 && o1 === 0 && o2 === 2) ||
    (o0 === 192 && o1 === 168) ||
    (o0 === 198 && (o1 === 18 || o1 === 19)) ||
    (o0 === 198 && o1 === 51 && o2 === 100) ||
    (o0 === 203 && o1 === 0 && o2 === 113)
  );
}

export function parseIpv4Literal(host: string): [number, number, number, number] | null {
  const parts = host.split('.');
  if (parts.length !== 4) return null;
  if (!parts.every((p) => /^\d{1,3}$/.test(p))) return null;
  const nums = parts.map((p) => Number(p));
  if (nums.some((n) => n < 0 || n > 255)) return null;
  return [nums[0]!, nums[1]!, nums[2]!, nums[3]!];
}

function expandIpv6Segments(rawHost: string): number[] | null {
  let clean = rawHost.toLowerCase();
  if (clean.includes('%')) return null;
  const lastColon = clean.lastIndexOf(':');
  if (lastColon !== -1 && clean.slice(lastColon + 1).includes('.')) {
    const v4 = parseIpv4Literal(clean.slice(lastColon + 1));
    if (!v4) return null;
    const hi = ((v4[0] << 8) | v4[1]).toString(16);
    const lo = ((v4[2] << 8) | v4[3]).toString(16);
    clean = `${clean.slice(0, lastColon + 1)}${hi}:${lo}`;
  }
  const halves = clean.split('::');
  if (halves.length > 2) return null;

  const parsePart = (part: string): number[] | null => {
    if (!part) return [];
    const tokens = part.split(':');
    const out: number[] = [];
    for (const token of tokens) {
      if (!/^[0-9a-f]{1,4}$/.test(token)) return null;
      out.push(Number.parseInt(token, 16));
    }
    return out;
  };

  if (halves.length === 1) {
    const full = parsePart(halves[0]!);
    return full && full.length === 8 ? full : null;
  }
  const left = parsePart(halves[0]!);
  const right = parsePart(halves[1]!);
  if (!left || !right || left.length + right.length >= 8) return null;
  const fill = new Array<number>(8 - left.length - right.length).fill(0);
  return [...left, ...fill, ...right];
}

export function isBlockedIpv6Literal(host: string): boolean {
  const s = expandIpv6Segments(host);
  if (!s) return true;
  const isUnspecified = s.every((x) => x === 0);
  const isLoopback = s.slice(0, 7).every((x) => x === 0) && s[7] === 1;
  const isMulticast = (s[0]! & 0xff00) === 0xff00;
  const isUla = (s[0]! & 0xfe00) === 0xfc00;
  const isLinkLocal = (s[0]! & 0xffc0) === 0xfe80;
  const isSiteLocal = (s[0]! & 0xffc0) === 0xfec0;
  const isDoc = s[0] === 0x2001 && s[1] === 0x0db8;
  const isDiscard = s[0] === 0x0100 && s[1] === 0 && s[2] === 0 && s[3] === 0;
  const isTeredo = s[0] === 0x2001 && s[1] === 0x0000;
  const is6to4 = s[0] === 0x2002;
  const is6to4Private =
    is6to4 && isBlockedIpv4Tuple((s[1]! >> 8) & 0xff, s[1]! & 0xff, (s[2]! >> 8) & 0xff, s[2]! & 0xff);
  const isNat64 =
    (s[0] === 0x0064 && s[1] === 0xff9b && s[2] === 0 && s[3] === 0 && s[4] === 0 && s[5] === 0) ||
    (s[0] === 0x0064 && s[1] === 0xff9b && s[2] === 0x0001);
  const isV4Mapped =
    s[0] === 0 && s[1] === 0 && s[2] === 0 && s[3] === 0 && s[4] === 0 && s[5] === 0xffff;
  const isV4Compat =
    s[0] === 0 && s[1] === 0 && s[2] === 0 && s[3] === 0 && s[4] === 0 && s[5] === 0 && !isUnspecified && !isLoopback;
  const mappedBlocked =
    (isV4Mapped || isV4Compat) &&
    isBlockedIpv4Tuple((s[6]! >> 8) & 0xff, s[6]! & 0xff, (s[7]! >> 8) & 0xff, s[7]! & 0xff);
  return (
    isUnspecified ||
    isLoopback ||
    isMulticast ||
    isUla ||
    isLinkLocal ||
    isSiteLocal ||
    isDoc ||
    isDiscard ||
    isTeredo ||
    is6to4Private ||
    isNat64 ||
    mappedBlocked
  );
}

export function isBlockedHostname(rawHostname: string): string | null {
  const host = rawHostname.toLowerCase().replace(/\.+$/, '');
  if (
    !host ||
    host === 'example.com' ||
    host.endsWith('.example.com') ||
    host.endsWith('.example') ||
    host.includes('.example.') ||
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal')
  ) {
    return 'Private, placeholder, or loopback hosts are blocked.';
  }
  if (isBlockedPrcHost(host)) {
    return `Blocked host domain: ${host}`;
  }
  if (host.startsWith('[') && host.endsWith(']')) {
    if (isBlockedIpv6Literal(host.slice(1, -1))) {
      return 'Private, loopback, or reserved IPv6 targets are blocked.';
    }
    return null;
  }
  const v4 = parseIpv4Literal(host);
  if (v4 && isBlockedIpv4Tuple(v4[0], v4[1], v4[2], v4[3])) {
    return 'Private, loopback, or reserved IPv4 targets are blocked.';
  }
  return null;
}

export function hasUnsafeUrlChars(clean: string): boolean {
  for (let i = 0; i < clean.length; i += 1) {
    const code = clean.charCodeAt(i);
    if (
      code <= 32 ||
      code === 127 ||
      code === 34 ||
      code === 39 ||
      code === 92 ||
      code === 96 ||
      code === 36
    ) {
      return true;
    }
  }
  return false;
}
