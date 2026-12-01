const os = require('os');

function getActiveLanIPv4Addresses() {
  const interfaces = os.networkInterfaces();
  const results = [];

  for (const [name, addrs] of Object.entries(interfaces)) {
    if (!addrs) continue;
    for (const addr of addrs) {
      if (addr.family === 'IPv4' && !addr.internal) {
        results.push({
          interfaceName: name,
          address: addr.address,
          netmask: addr.netmask,
          cidr: addr.cidr || null,
        });
      }
    }
  }
  return results;
}

function getBackendDiagnostics(sessionManager, serverConfig) {
  const lanAddresses = getActiveLanIPv4Addresses();
  return {
    status: 'ok',
    uptimeSeconds: Math.floor(process.uptime()),
    bindHost: serverConfig.bindHost,
    port: serverConfig.port,
    lanAddresses,
    receiverEndpoint: `ws://127.0.0.1:${serverConfig.port}/ws`,
    senderEndpoints: lanAddresses.map(
      (item) => `ws://${item.address}:${serverConfig.port}/ws`
    ),
    session: sessionManager.getStatusSnapshot(),
    timestamp: Date.now(),
  };
}

module.exports = {
  getActiveLanIPv4Addresses,
  getBackendDiagnostics,
};
