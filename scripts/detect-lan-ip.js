const os = require('os');

const VIRTUAL_INTERFACE_PATTERNS = [
  /vethernet/i,
  /virtual/i,
  /vmware/i,
  /vbox/i,
  /virtualbox/i,
  /hyper-v/i,
  /wsl/i,
  /docker/i,
  /loopback/i,
  /tailscale/i,
  /zerotier/i,
  /bluetooth/i,
];

function isPrivateLanIPv4(ip) {
  if (/^192\.168\./.test(ip)) return true;
  if (/^10\./.test(ip)) return true;
  const match = ip.match(/^172\.(\d+)\./);
  if (match) {
    const second = Number(match[1]);
    return second >= 16 && second <= 31;
  }
  return false;
}

function scoreInterface(ifaceName, address) {
  let score = 0;
  const isVirtual = VIRTUAL_INTERFACE_PATTERNS.some((re) => re.test(ifaceName));
  if (!isVirtual) score += 50;
  if (/wi-?fi|wlan|wireless/i.test(ifaceName)) score += 30;
  if (/ethernet|eth\d/i.test(ifaceName)) score += 25;
  if (isPrivateLanIPv4(address)) score += 20;
  if (/^169\.254\./.test(address)) score -= 100; // Link-local APIPA
  return score;
}

function detectLanInterfaces() {
  const raw = os.networkInterfaces();
  const list = [];

  for (const [name, addrs] of Object.entries(raw)) {
    if (!addrs) continue;
    for (const addr of addrs) {
      if (addr.family === 'IPv4' && !addr.internal) {
        list.push({
          interfaceName: name,
          address: addr.address,
          netmask: addr.netmask,
          mac: addr.mac,
          isPrivateLan: isPrivateLanIPv4(addr.address),
          isVirtual: VIRTUAL_INTERFACE_PATTERNS.some((re) => re.test(name)),
          score: scoreInterface(name, addr.address),
        });
      }
    }
  }

  list.sort((a, b) => b.score - a.score);
  return list;
}

function pickBestLanInterface() {
  const list = detectLanInterfaces();
  return list.length > 0 ? list[0] : null;
}

if (require.main === module) {
  const interfaces = detectLanInterfaces();
  if (interfaces.length === 0) {
    console.error('No active non-internal IPv4 network interfaces detected.');
    process.exit(1);
  }

  console.log('Detected active IPv4 network interfaces:');
  interfaces.forEach((iface, idx) => {
    const tag = idx === 0 ? ' [RECOMMENDED]' : iface.isVirtual ? ' [VIRTUAL]' : '';
    console.log(`  ${idx + 1}. ${iface.interfaceName}: ${iface.address}${tag}`);
  });
}

module.exports = {
  detectLanInterfaces,
  pickBestLanInterface,
  isPrivateLanIPv4,
};
