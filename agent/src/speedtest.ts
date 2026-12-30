import type { AgentStore, SpeedtestResultRow } from "./store.ts";

export interface SpeedtestResult {
  download_mbps: number;
  upload_mbps: number;
  ping_ms: number;
}

function bitsPerSecondToMbps(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? (value * 8) / 1_000_000 : null;
}
function numberField(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}

// Accepts both Ookla JSON and the plain text report. A bandwidth is bytes per second.
export function parseSpeedtest(text: string): SpeedtestResult | null {
  try {
    const parsed: unknown = JSON.parse(text);
    if (typeof parsed === "object" && parsed !== null) {
      const obj = parsed as Record<string, unknown>;
      const rate = (value: unknown) => {
        if (typeof value === "object" && value !== null) {
          const inner = value as Record<string, unknown>;
          return bitsPerSecondToMbps(inner.bandwidth) ?? numberField(inner.mbps) ?? numberField(inner.download_mbps);
        }
        return numberField(value) ?? bitsPerSecondToMbps(value);
      };
      const latency = (value: unknown) => {
        if (typeof value === "object" && value !== null) {
          const inner = value as Record<string, unknown>;
          return numberField(inner.latency) ?? numberField(inner.ping_ms);
        }
        return numberField(value);
      };
      const download = rate(obj.download ?? obj.download_mbps);
      const upload = rate(obj.upload ?? obj.upload_mbps);
      const ping = latency(obj.ping ?? obj.ping_ms);
      if (download !== null && upload !== null && ping !== null) return { download_mbps: download, upload_mbps: upload, ping_ms: ping };
    }
  } catch { /* not JSON, try the text report */ }
  const download = text.match(/Download:\s*([\d.]+)\s*M(?:bit|bps)/i);
  const upload = text.match(/Upload:\s*([\d.]+)\s*M(?:bit|bps)/i);
  const ping = text.match(/Ping:\s*([\d.]+)\s*ms/i);
  if (download && upload && ping) {
    return { download_mbps: Number(download[1]), upload_mbps: Number(upload[1]), ping_ms: Number(ping[1]) };
  }
  return null;
}

export interface SpeedtestOptions {
  store: AgentStore;
  now: () => number;
  program: string | null;
  broadcast: (frame: Record<string, unknown>) => void;
  timeoutMs?: number;
  finishAuditFailure?: boolean;
}

export interface StartResult { status: number; body: Record<string, unknown> }

export class SpeedtestRunner {
  private busy = false;
  private proc: ReturnType<typeof Bun.spawn> | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private deviceId: string | null = null;
  private cancelled: string | null = null;
  private timedOut = false;
  constructor(private readonly opts: SpeedtestOptions) {}

  start(deviceId: string): StartResult {
    if (this.busy) return { status: 409, body: { error: "speedtest_busy", message: "A speed test is already running." } };
    if (!this.opts.program) return { status: 503, body: { error: "speedtest_unavailable", message: "No speed test program is installed." } };
    try {
      this.opts.store.auditMutation({
        device_id: deviceId, path: "speedtest", action: "speedtest_run",
        bytes: 0, result: "started", created_at: this.opts.now(),
      }, () => {});
    } catch {
      return { status: 503, body: { error: "audit_unavailable", message: "Audit insert failed; no speed test was started." } };
    }
    this.busy = true;
    this.deviceId = deviceId;
    this.cancelled = null;
    this.timedOut = false;
    void this.run();
    return { status: 200, body: { started: true } };
  }

  cancel(reason: string): void {
    if (!this.busy) return;
    this.cancelled = `speedtest_cancelled_${reason}`;
    if (this.timer) clearTimeout(this.timer);
    if (this.proc) { try { this.proc.kill(); } catch { /* already gone */ } }
  }

  private async exec(argv: string[]): Promise<{ text: string; code: number }> {
    const proc = Bun.spawn(argv, { stdin: "ignore", stdout: "pipe", stderr: "ignore" });
    this.proc = proc;
    const stdout = proc.stdout;
    if (!stdout || typeof stdout === "number") throw new Error("speedtest_failed");
    const text = await new Response(stdout).text();
    const code = await proc.exited;
    if (this.proc === proc) this.proc = null;
    return { text, code };
  }

  private async run(): Promise<void> {
    const program = this.opts.program!;
    const startedAt = this.opts.now();
    let error: string | null = null;
    let result: SpeedtestResult | null = null;
    // One deadline covers both attempts. Killing a timed-out process must not
    // re-arm the clock for the text fallback, or a hang could keep busy forever.
    this.timer = setTimeout(() => {
      this.timedOut = true;
      if (this.proc) { try { this.proc.kill(); } catch { /* gone */ } }
    }, this.opts.timeoutMs ?? 120_000);
    try {
      const first = await this.exec([program, "--format=json"]);
      if (this.cancelled) error = this.cancelled;
      else if (this.timedOut) error = "speedtest_timeout";
      else if (first.code === 0) result = parseSpeedtest(first.text);
      // A nonzero exit or a failed JSON parse retries once with the plain argv,
      // but never past the original deadline.
      if (!result && !error && !this.timedOut) {
        const second = await this.exec([program]);
        if (this.cancelled) error = this.cancelled;
        else if (this.timedOut) error = "speedtest_timeout";
        else if (second.code !== 0) error = `speedtest_exit_${second.code}`;
        else result = parseSpeedtest(second.text);
        if (!result && !error) error = "speedtest_parse_failed";
      }
      if (this.timedOut && !error) error = "speedtest_timeout";
    } catch (err) {
      error = this.cancelled ?? (this.timedOut ? "speedtest_timeout"
        : err instanceof Error && err.message.startsWith("speedtest_") ? err.message : "speedtest_failed");
    } finally {
      if (this.timer) clearTimeout(this.timer);
      this.timer = null;
      this.proc = null;
    }
    this.finish(result, error, startedAt);
    this.busy = false;
  }

  private finish(result: SpeedtestResult | null, error: string | null, startedAt: number): void {
    const finishedAt = this.opts.now();
    const row: SpeedtestResultRow = {
      tool: this.opts.program ?? "unavailable",
      download_mbps: result?.download_mbps ?? null,
      upload_mbps: result?.upload_mbps ?? null,
      ping_ms: result?.ping_ms ?? null,
      started_at: startedAt, finished_at: finishedAt, error,
    };
    // The result is stored independently of audit: a dead audit sink must not lose it.
    let stored = true;
    try { this.opts.store.createSpeedtestResult(row); } catch { stored = false; }
    let auditFailed = false;
    try {
      if (this.opts.finishAuditFailure) throw new Error("finish_audit_failed");
      this.opts.store.auditMutation({
        device_id: this.deviceId, path: "speedtest", action: "speedtest_run",
        bytes: 0, result: error ?? "ok", created_at: finishedAt,
      }, () => {});
    } catch { auditFailed = true; }
    this.opts.broadcast({
      type: "event", event: "speedtest_result", tool: row.tool,
      download_mbps: row.download_mbps, upload_mbps: row.upload_mbps,
      ping_ms: row.ping_ms, finished_ts: finishedAt,
      ...(error ? { error } : {}), ...(auditFailed ? { audit: "failed" } : {}),
      ...(stored ? {} : { storage: "failed" }),
    });
  }
}