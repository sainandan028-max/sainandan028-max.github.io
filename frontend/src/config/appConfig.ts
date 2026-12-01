export interface AppConfig {
  lanIp: string;
  port: number;
  interfaceName?: string;
  senderWebSocketUrl: string;
  receiverWebSocketUrl: string;
  updatedAt?: string;
}

let cachedConfig: AppConfig | null = null;

export async function loadAppConfig(): Promise<AppConfig> {
  if (cachedConfig) return cachedConfig;

  const response = await fetch(`/config.json?t=${Date.now()}`, {
    cache: 'no-store',
  });

  if (!response.ok) {
    throw new Error(
      `Failed to load /config.json (HTTP ${response.status}). Run "npm run configure-lan" on the laptop and redeploy.`
    );
  }

  const data = (await response.json()) as Partial<AppConfig>;
  if (!data.senderWebSocketUrl || !data.receiverWebSocketUrl) {
    throw new Error(
      'Invalid /config.json: missing senderWebSocketUrl or receiverWebSocketUrl.'
    );
  }

  cachedConfig = {
    lanIp: data.lanIp || '',
    port: data.port || 8787,
    interfaceName: data.interfaceName,
    senderWebSocketUrl: data.senderWebSocketUrl,
    receiverWebSocketUrl: data.receiverWebSocketUrl,
    updatedAt: data.updatedAt,
  };
  return cachedConfig;
}

export function wsUrlToHttpBase(wsUrl: string): string {
  const url = new URL(wsUrl);
  const protocol = url.protocol === 'wss:' ? 'https:' : 'http:';
  return `${protocol}//${url.host}`;
}
