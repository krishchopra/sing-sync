import dgram from 'node:dgram';
import net from 'node:net';

export interface Path { delayMs: number; jitterMs?: number; loss?: number }
/** What each direction of the call suffers. */
export interface Link { aToB: Path; bToA: Path }
export type Side = 'A' | 'B';

/** Small seeded generator, so a failing run can be repeated with the same losses. */
function random(seed: number): () => number {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
}

/**
 * A long-distance link for WebRTC. Browser throttling does not touch WebRTC, so every
 * ICE candidate a browser is given is swapped for a port here that stands in for the other
 * browser. Neither side ever learns a real address, so no media can skip the link.
 */
export class UdpLink {
  stats = { aToB: { sent: 0, lost: 0 }, bToA: { sent: 0, lost: 0 } };
  link: Link;
  private standIns = new Map<string, Promise<dgram.Socket>>();
  private owner = new Map<string, Side>();
  private lastDue = { aToB: 0, bToA: 0 };
  private rand: () => number;
  private closed = false;

  constructor(link: Link, seed = 1) { this.link = link; this.rand = random(seed); }

  /** Rewrites one candidate line belonging to `side`. Returns null for one that can't be relayed. */
  async rewrite(side: Side, line: string): Promise<string | null> {
    const f = line.split(' ');
    const [proto, ip, port] = [f[2]?.toLowerCase(), f[4], Number(f[5])];
    if (proto !== 'udp' || f[7] !== 'host' || !net.isIPv4(ip)) return null;
    f[5] = String((await this.standIn(side, ip, port)).address().port);
    return f.join(' ');
  }

  private standIn(side: Side, ip: string, port: number): Promise<dgram.Socket> {
    const key = `${ip}:${port}`;
    const known = this.standIns.get(key);
    if (known) return known;
    this.owner.set(key, side);
    const made = new Promise<dgram.Socket>((resolve, reject) => {
      const s = dgram.createSocket('udp4');
      s.once('error', reject);
      s.on('message', (msg, from) => void this.carry(msg, from, side, ip, port));
      s.bind(0, ip, () => resolve(s));
    });
    this.standIns.set(key, made);
    return made;
  }

  private async carry(msg: Buffer, from: dgram.RemoteInfo, to: Side, ip: string, port: number) {
    const dir = to === 'B' ? 'aToB' : 'bToA';
    const path = this.link[dir];
    this.stats[dir].sent++;
    if (this.rand() < (path.loss ?? 0)) { this.stats[dir].lost++; return; }
    // Queueing delay: always adds, sometimes a lot, and keeps packets in order.
    const jitter = Math.min(5, -Math.log(1 - this.rand())) * (path.jitterMs ?? 0);
    const now = performance.now();
    const due = Math.max(this.lastDue[dir], now + path.delayMs + jitter);
    this.lastDue[dir] = due;
    const out = await this.standIn(to === 'B' ? 'A' : 'B', from.address, from.port);
    setTimeout(() => { if (!this.closed) out.send(msg, port, ip); }, due - performance.now());
  }

  async close() {
    this.closed = true;
    for (const s of this.standIns.values()) (await s).close();
  }
}

/** Delays every byte between one browser and the app server, page loads and WebSocket alike. */
export async function tcpLink(targetPort: number, oneWayMs: () => number) {
  const open = new Set<net.Socket>();
  const pipe = (from: net.Socket, to: net.Socket) => {
    from.on('data', (d) => setTimeout(() => { if (!to.destroyed) to.write(d); }, oneWayMs()));
    from.on('close', () => setTimeout(() => to.destroy(), oneWayMs() + 5));
    from.on('error', () => {});
  };
  const server = net.createServer((client) => {
    const upstream = net.connect(targetPort, '127.0.0.1');
    for (const s of [client, upstream]) { s.setNoDelay(true); open.add(s); s.on('close', () => open.delete(s)); }
    pipe(client, upstream); pipe(upstream, client);
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  return {
    port: (server.address() as net.AddressInfo).port,
    close: () => { for (const s of open) s.destroy(); server.close(); },
  };
}
