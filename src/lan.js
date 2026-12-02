import { execFileSync } from 'node:child_process';
import { networkInterfaces } from 'node:os';
import { domainToASCII } from 'node:url';

function selectAddress() {
  const interfaces = networkInterfaces();
  const valid = entry => entry.family === 'IPv4' && !entry.internal;
  const requested = process.env.WORKBENCH_LAN_ADDRESS;
  if (requested) {
    if (Object.values(interfaces).flat().some(entry => valid(entry) && entry.address === requested)) return requested;
    throw new Error('WORKBENCH_LAN_ADDRESS 须为本机一个已启用的非回环 IPv4 地址。');
  }
  const privateAddress = entry => valid(entry) &&
    /^(?:10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)/.test(entry.address);
  let name;
  if (process.platform === 'linux') {
    const route = execFileSync('ip', ['-4', 'route', 'show', 'default'], { encoding: 'utf8' });
    name = route.match(/^default[^\n]*\bdev (\S+)/m)?.[1];
  } else {
    const route = execFileSync('/sbin/route', ['-n', 'get', 'default'], { encoding: 'utf8' });
    name = route.match(/^\s*interface:\s*(\S+)/m)?.[1];
  }
  const entry = interfaces[name]?.find(privateAddress);
  if (entry) return entry.address;
  throw new Error('找不到默认局域网地址。请设置 WORKBENCH_LAN_ADDRESS。');
}

export function prepareLan() {
  const address = selectAddress();
  const configuredHost = process.env.WORKBENCH_LAN_HOSTNAME;
  const hostname = configuredHost ? domainToASCII(configuredHost).toLowerCase() : null;
  if (configuredHost && (/[\/:@?#\s\\]/.test(configuredHost) || !hostname || hostname.length > 253 ||
      !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(hostname))) {
    throw new Error('WORKBENCH_LAN_HOSTNAME 必须是域名，不含协议、路径或端口。');
  }
  return { address, hostname };
}
