const fs = require('fs');
const path = require('path');
const readline = require('readline');
const { detectLanInterfaces } = require('./detect-lan-ip');

function readPortFromEnv() {
  const envPath = path.resolve(__dirname, '..', '.env');
  if (fs.existsSync(envPath)) {
    const content = fs.readFileSync(envPath, 'utf8');
    const match = content.match(/^PORT=(\d+)/m);
    if (match) return Number(match[1]);
  }
  return Number(process.env.PORT || 8787);
}

function buildConfig(lanIp, port, interfaceName) {
  return {
    lanIp,
    port,
    interfaceName: interfaceName || 'manual',
    senderWebSocketUrl: `ws://${lanIp}:${port}/ws`,
    receiverWebSocketUrl: `ws://127.0.0.1:${port}/ws`,
    updatedAt: new Date().toISOString(),
  };
}

function writeConfigFile(config) {
  const targetPath = path.resolve(__dirname, '..', 'frontend', 'public', 'config.json');
  fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  fs.writeFileSync(targetPath, JSON.stringify(config, null, 2) + '\n', 'utf8');
  return targetPath;
}

async function promptSelection(interfaces) {
  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
  });

  return new Promise((resolve) => {
    console.log('\nMultiple active IPv4 interfaces detected:');
    interfaces.forEach((iface, idx) => {
      const notes = [];
      if (idx === 0) notes.push('RECOMMENDED');
      if (iface.isVirtual) notes.push('VIRTUAL');
      const suffix = notes.length ? ` [${notes.join(', ')}]` : '';
      console.log(`  ${idx + 1}. ${iface.interfaceName} -> ${iface.address}${suffix}`);
    });
    rl.question('\nSelect interface number [default 1]: ', (answer) => {
      rl.close();
      const trimmed = answer.trim();
      if (!trimmed) {
        resolve(interfaces[0]);
        return;
      }
      const num = Number(trimmed);
      if (!Number.isInteger(num) || num < 1 || num > interfaces.length) {
        console.log('Invalid selection. Using recommended interface #1.');
        resolve(interfaces[0]);
        return;
      }
      resolve(interfaces[num - 1]);
    });
  });
}

async function main() {
  const args = process.argv.slice(2);
  const autoMode = args.includes('--auto');
  const ipArg = args.find((a) => a.startsWith('--ip='));
  const portArg = args.find((a) => a.startsWith('--port='));
  const urlArg = args.find((a) => a.startsWith('--url='));

  const port = portArg ? Number(portArg.split('=')[1]) : readPortFromEnv();

  if (urlArg) {
    const rawUrl = urlArg.split('=')[1].trim().replace(/\/+$/, '');
    const wsUrl = rawUrl
      .replace(/^https:\/\//i, 'wss://')
      .replace(/^http:\/\//i, 'ws://');
    const finalWsUrl = wsUrl.endsWith('/ws') ? wsUrl : `${wsUrl}/ws`;
    const config = {
      lanIp: 'remote',
      port,
      interfaceName: 'remote-endpoint',
      senderWebSocketUrl: finalWsUrl,
      receiverWebSocketUrl: `ws://127.0.0.1:${port}/ws`,
      updatedAt: new Date().toISOString(),
    };
    const writtenPath = writeConfigFile(config);
    console.log('\n==========================================================');
    console.log('  FRONTEND CONFIGURATION UPDATED (REMOTE ENDPOINT)');
    console.log('==========================================================');
    console.log(`  File: ${writtenPath}`);
    console.log(JSON.stringify(config, null, 2));
    console.log('==========================================================\n');
    return;
  }
  let selectedIp = ipArg ? ipArg.split('=')[1].trim() : null;
  let selectedName = 'manual';

  if (!selectedIp) {
    const interfaces = detectLanInterfaces();
    if (interfaces.length === 0) {
      console.error('ERROR: No active non-internal IPv4 LAN interface found.');
      console.error('Connect your laptop to Wi-Fi or Ethernet and try again.');
      process.exit(1);
    }

    let chosen;
    if (interfaces.length === 1 || autoMode || !process.stdin.isTTY) {
      chosen = interfaces[0];
    } else {
      chosen = await promptSelection(interfaces);
    }
    selectedIp = chosen.address;
    selectedName = chosen.interfaceName;
  }

  const config = buildConfig(selectedIp, port, selectedName);
  const writtenPath = writeConfigFile(config);

  console.log('\n==========================================================');
  console.log('  FRONTEND CONFIGURATION UPDATED');
  console.log('==========================================================');
  console.log(`  File: ${writtenPath}`);
  console.log('\n  Exact configuration to deploy to GitHub Pages:');
  console.log(JSON.stringify(config, null, 2));
  console.log('\n  Next steps if deploying to GitHub Pages:');
  console.log('    git add frontend/public/config.json');
  console.log('    git commit -m "Update laptop LAN IP configuration"');
  console.log('    git push');
  console.log('==========================================================\n');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
