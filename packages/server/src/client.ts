/**
 * Connect a `Member` to a coordination server over HTTP: everything between members travels
 * sealed through the relay, renewals and claims go to the witness.
 *
 * The transport opens incoming envelopes with the session key of their generation and hands
 * the plaintext to the member. Hooks let a test harness see every send and every delivery.
 */
import { open, seal } from "../../typescript/src/keys.ts";
import type { Member, SendMeta, Transport } from "../../typescript/src/member.ts";
import type { Rand } from "../../typescript/src/rng.ts";
import type { ClaimResultMsg, MemberId, Message, Scope, SealedMsg } from "../../typescript/src/types.ts";

export interface HttpTransportOptions {
  url: string;
  lookup: string;
  /** The server's member id (as listed in the record). */
  server: MemberId;
  rand: Rand;
  /** Called when a message is put on the wire (claims, renewals, lease messages at send time). */
  onSend?: (from: Member, msg: Message, to: MemberId[], meta: SendMeta) => void;
  /** Called just before an incoming message is handed to the member; return false to drop it. */
  onReceive?: (to: Member, from: MemberId, msg: Message) => boolean;
}

function scopeOf(m: Message): Scope {
  if (m.type === "record" || m.type === "owner_state") return m.lease.scope;
  if ("scope" in m && typeof m.scope === "string") return m.scope as Scope;
  return "show";
}

export class HttpTransport implements Transport {
  readonly o: HttpTransportOptions;
  private readonly streams = new Map<MemberId, AbortController>();
  readonly errors: string[] = [];
  private inflight = new Set<Promise<unknown>>();

  constructor(o: HttpTransportOptions) {
    this.o = o;
  }

  private track<T>(p: Promise<T>): void {
    const q = p.catch((e: unknown) => { this.errors.push(String(e)); }).finally(() => this.inflight.delete(q));
    this.inflight.add(q);
  }

  /** Wait for every request this transport started. */
  async settle(): Promise<void> {
    while (this.inflight.size) await Promise.all([...this.inflight]);
  }

  send(from: Member, msg: Message, to: MemberId[], meta: SendMeta): void {
    this.o.onSend?.(from, msg, to, meta);
    if (msg.type === "claim") {
      this.track(fetch(`${this.o.url}/v0/claim`, { method: "POST", body: JSON.stringify(msg) }).then(async (r) => {
        if (!r.ok) throw new Error(`claim: HTTP ${r.status}`);
        const res = (await r.json()) as ClaimResultMsg;
        if (this.o.onReceive?.(from, this.o.server, res) !== false) from.deliver(this.o.server, res);
      }));
      return;
    }
    if (msg.type === "sealed") {
      // a renewal for the witness (the engine already sealed it), not relayed
      this.post(from, { from: from.id, to: [], ...(meta.proof ? { proof: meta.proof } : {}), envelope: msg });
      return;
    }
    const recipients = to.filter((r) => r !== from.id);
    if (to.includes(from.id)) queueMicrotask(() => {
      if (this.o.onReceive?.(from, from.id, msg) !== false) from.deliver(from.id, msg);
    });
    if (!recipients.length) return;
    const gen = from.record?.key_gen ?? from.book?.keyGen ?? 0;
    const key = from.sessionKey(gen);
    if (!key) {
      this.errors.push(`${from.id} has no session key ${gen}`);
      return;
    }
    const s = from.scopes.get(scopeOf(msg));
    const env = seal(msg, { lookup: this.o.lookup, scope: scopeOf(msg), epoch: Math.max(1, s?.epoch ?? 1), keyGen: gen, to: "all", key }, this.o.rand);
    this.post(from, { from: from.id, to: recipients, envelope: env });
  }

  private post(from: Member, body: unknown): void {
    this.track(fetch(`${this.o.url}/v0/send`, { method: "POST", body: JSON.stringify(body) }).then((r) => {
      if (!r.ok) throw new Error(`send from ${from.id}: HTTP ${r.status}`);
      return r.arrayBuffer();
    }));
  }

  /** Subscribe a member to its relayed envelopes. */
  connect(m: Member): Promise<void> {
    const ac = new AbortController();
    this.streams.get(m.id)?.abort();
    this.streams.set(m.id, ac);
    return new Promise((ready, fail) => {
      fetch(`${this.o.url}/v0/events?lookup=${this.o.lookup}&member=${m.id}`, { signal: ac.signal }).then(async (r) => {
        if (!r.ok || !r.body) throw new Error(`events: HTTP ${r.status}`);
        ready();
        const reader = r.body.getReader();
        const dec = new TextDecoder();
        let buf = "";
        for (;;) {
          const { value, done } = await reader.read();
          if (done) return;
          buf += dec.decode(value, { stream: true });
          let i: number;
          while ((i = buf.indexOf("\n\n")) >= 0) {
            const block = buf.slice(0, i);
            buf = buf.slice(i + 2);
            const data = block.split("\n").find((l) => l.startsWith("data: "));
            if (!data) continue;
            const { from, envelope } = JSON.parse(data.slice(6)) as { from: MemberId; envelope: SealedMsg };
            const key = m.sessionKey(envelope.key_gen);
            const inner = key ? open(envelope, key) : null;
            if (!inner || !m.powered) continue;
            if (this.o.onReceive?.(m, from, inner) === false) continue;
            m.deliver(from, inner);
          }
        }
      }).catch((e: unknown) => {
        if ((e as Error).name === "AbortError") return;
        this.errors.push(String(e));
        fail(e as Error);
      });
    });
  }

  disconnect(m: Member): void {
    this.streams.get(m.id)?.abort();
    this.streams.delete(m.id);
  }

  close(): void {
    for (const ac of this.streams.values()) ac.abort();
    this.streams.clear();
  }
}
