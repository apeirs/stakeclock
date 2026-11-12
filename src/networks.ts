// Public endpoints per network. Several RPC nodes each, tried in order.
// Ghostnet was retired in 2026; Shadownet is the long-running testnet.

export interface Network {
  name: string;
  rpc: string[];
  tzkt: string;
}

export const NETWORKS: Record<string, Network> = {
  mainnet: {
    name: 'mainnet',
    rpc: ['https://rpc.tzkt.io/mainnet', 'https://mainnet.smartpy.io', 'https://rpc.tzbeta.net'],
    tzkt: 'https://api.tzkt.io',
  },
  shadownet: {
    name: 'shadownet',
    rpc: ['https://rpc.shadownet.teztnets.com', 'https://rpc.tzkt.io/shadownet'],
    tzkt: 'https://api.shadownet.tzkt.io',
  },
};

export function network(name: string, rpc?: string[], tzkt?: string): Network {
  const base = NETWORKS[name];
  if (!base && !(rpc?.length && tzkt)) {
    throw new Error(`unknown network ${JSON.stringify(name)} (known: ${Object.keys(NETWORKS).join(', ')}; or pass --rpc and --tzkt)`);
  }
  return {
    name: base?.name ?? name,
    rpc: (rpc?.length ? rpc : base!.rpc).map(trimSlash),
    tzkt: trimSlash(tzkt ?? base!.tzkt),
  };
}

const trimSlash = (u: string) => u.replace(/\/+$/, '');
