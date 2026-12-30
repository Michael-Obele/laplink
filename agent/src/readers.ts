// Kernel assumptions for /proc: USER_HZ=100 (CLK_TCK) converts process ticks to
// seconds and PAGE_SIZE=4096 converts rss pages to bytes. Both match the Linux
// build laptop; change both here together if a target kernel differs.
import { readdirSync, readFileSync, statfsSync } from "node:fs";
import { join } from "node:path";

export type Reasons = Record<string, string>;

const USER_HZ = 100;
const PAGE_SIZE = 4096;

function text(path: string): string | null {
  try { return readFileSync(path, "utf8").trim(); } catch { return null; }
}
function number(path: string): number | null {
  const value = text(path);
  if (value === null) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}
function round(value: number): number { return Math.round(value * 10) / 10; }

// ---------- battery ----------
export interface BatteryReading {
  percent: number | null;
  state: "charging" | "discharging" | "full" | "unknown" | null;
  plugged: boolean | null;
  seconds_to_empty: number | null;
  seconds_to_full: number | null;
  health_percent: number | null;
  cycles: number | null;
  reasons: Reasons;
}

function batteryState(raw: string | null): BatteryReading["state"] {
  switch ((raw ?? "").toLowerCase()) {
    case "charging": return "charging";
    case "discharging": return "discharging";
    case "full": return "full";
    default: return "unknown";
  }
}

export function readBattery(base = "/sys/class/power_supply"): BatteryReading {
  const reasons: Reasons = {};
  let name: string | null = null;
  try { name = readdirSync(base).find((entry) => entry.startsWith("BAT")) ?? null; } catch { name = null; }
  if (!name) {
    reasons.no_battery = "no_battery";
    return { percent: null, state: null, plugged: null, seconds_to_empty: null, seconds_to_full: null, health_percent: null, cycles: null, reasons };
  }
  const dir = join(base, name);
  const percent = number(join(dir, "capacity"));
  const status = text(join(dir, "status"));
  const power = number(join(dir, "power_now"));
  const energy = number(join(dir, "energy_now"));
  const energyFull = number(join(dir, "energy_full"));
  const state = status === null ? null : batteryState(status);
  const health = number(join(dir, "health"));
  const cycles = number(join(dir, "cycle_count"));
  if (percent === null) reasons.percent = "capacity_unreadable";
  if (state === null) reasons.state = "status_unreadable";
  if (health === null) reasons.health_percent = "health_unreadable";
  if (cycles === null) reasons.cycles = "cycles_unreadable";

  let secondsToEmpty: number | null = null;
  let secondsToFull: number | null = null;
  if (state === "discharging" && energy !== null && power !== null && power > 0) {
    secondsToEmpty = round((energy / power) * 3600);
  } else if (state === "charging" && energy !== null && energyFull !== null && power !== null && power > 0) {
    secondsToFull = round(((energyFull - energy) / power) * 3600);
  }
  if (secondsToEmpty === null) reasons.seconds_to_empty = "estimate_unavailable";
  if (secondsToFull === null) reasons.seconds_to_full = "estimate_unavailable";
  return {
    percent, state, plugged: state === null ? null : (state === "charging" || state === "full"),
    seconds_to_empty: secondsToEmpty, seconds_to_full: secondsToFull,
    health_percent: health, cycles, reasons,
  };
}

// ---------- cpu ----------
export interface CpuCounters { total: number[]; cores: number[][] }

export function readCpuCounters(path = "/proc/stat"): CpuCounters | null {
  const raw = text(path);
  if (raw === null) return null;
  const lines = raw.split("\n").filter((line) => /^cpu\d*\s/.test(line));
  const parse = (line: string) => line.trim().split(/\s+/).slice(1).map(Number);
  const total = lines.find((line) => /^cpu\s/.test(line));
  if (!total) return null;
  return { total: parse(total), cores: lines.filter((line) => /^cpu\d+\s/.test(line)).map(parse) };
}

export interface CpuDelta {
  percent: number | null;
  per_core: (number | null)[];
  user_percent: number | null;
  system_percent: number | null;
  reasons: Reasons;
}

export function cpuDelta(prev: CpuCounters, curr: CpuCounters): CpuDelta {
  const sum = (a: number[]) => a.reduce((x, y) => x + y, 0);
  const idle = (a: number[]) => (a[3] ?? 0) + (a[4] ?? 0);
  const dt = sum(curr.total) - sum(prev.total);
  if (dt <= 0) return { percent: null, per_core: [], user_percent: null, system_percent: null, reasons: { counter_reset: "counter_reset" } };
  const busy = (a: number[]) => sum(a) - idle(a);
  const pct = (delta: number) => round((delta / dt) * 100);
  const per_core = curr.cores.slice(0, prev.cores.length).map((core, i) => {
    const before = prev.cores[i];
    const coreDt = sum(core) - sum(before);
    return coreDt > 0 ? round(((busy(core) - busy(before)) / coreDt) * 100) : null;
  });
  const user = (curr.total[0] ?? 0) - (prev.total[0] ?? 0) + ((curr.total[1] ?? 0) - (prev.total[1] ?? 0));
  const system = (curr.total[2] ?? 0) - (prev.total[2] ?? 0) + ((curr.total[5] ?? 0) - (prev.total[5] ?? 0)) + ((curr.total[6] ?? 0) - (prev.total[6] ?? 0));
  return { percent: pct(busy(curr.total) - busy(prev.total)), per_core, user_percent: pct(user), system_percent: pct(system), reasons: {} };
}

// ---------- load / memory / uptime ----------
export interface LoadReading { one: number | null; five: number | null; fifteen: number | null; running: number | null; total: number | null; reasons: Reasons }

export function readLoad(path = "/proc/loadavg"): LoadReading {
  const raw = text(path);
  if (raw === null) return { one: null, five: null, fifteen: null, running: null, total: null, reasons: { load: "loadavg_unreadable" } };
  const parts = raw.split(/\s+/);
  const counts = (parts[3] ?? "").split("/");
  const reasons: Reasons = {};
  const numOrNull = (field: string, v: string | undefined) => {
    if (v !== undefined && Number.isFinite(Number(v))) return Number(v);
    reasons[field] = "loadavg_unreadable";
    return null;
  };
  return {
    one: numOrNull("one", parts[0]), five: numOrNull("five", parts[1]), fifteen: numOrNull("fifteen", parts[2]),
    running: numOrNull("running", counts[0]), total: numOrNull("total", counts[1]), reasons,
  };
}

export interface MemoryReading { total_bytes: number | null; available_bytes: number | null; used_percent: number | null; swap_total_bytes: number | null; swap_free_bytes: number | null; reasons: Reasons }

export function readMemory(path = "/proc/meminfo"): MemoryReading {
  const raw = text(path);
  const empty: MemoryReading = { total_bytes: null, available_bytes: null, used_percent: null, swap_total_bytes: null, swap_free_bytes: null, reasons: { memory: "meminfo_unreadable" } };
  if (raw === null) return empty;
  const kb: Record<string, number> = {};
  for (const line of raw.split("\n")) {
    const match = line.match(/^(\w+):\s+(\d+)/);
    if (match) kb[match[1]] = Number(match[2]) * 1024;
  }
  const total = kb.MemTotal ?? null;
  const available = kb.MemAvailable ?? null;
  const reasons: Reasons = {};
  if (total === null) reasons.total_bytes = "meminfo_unreadable";
  if (available === null) reasons.available_bytes = "meminfo_unreadable";
  if (total === null || available === null || total <= 0) reasons.used_percent = "meminfo_unreadable";
  if (kb.SwapTotal === undefined) reasons.swap_total_bytes = "meminfo_unreadable";
  if (kb.SwapFree === undefined) reasons.swap_free_bytes = "meminfo_unreadable";
  return {
    total_bytes: total, available_bytes: available,
    used_percent: total !== null && available !== null && total > 0 ? round(((total - available) / total) * 100) : null,
    swap_total_bytes: kb.SwapTotal ?? null, swap_free_bytes: kb.SwapFree ?? null, reasons,
  };
}

export interface UptimeReading { uptime_seconds: number; boot_time: number }
export function readUptime(path = "/proc/uptime"): UptimeReading | null {
  const raw = text(path);
  if (raw === null) return null;
  const seconds = Number(raw.split(/\s+/)[0]);
  if (!Number.isFinite(seconds)) return null;
  return { uptime_seconds: seconds, boot_time: Date.now() - seconds * 1000 };
}

// ---------- disk space ----------
export interface DiskReading { mount: string; total_bytes: number | null; free_bytes: number | null; used_percent: number | null; reasons: Reasons }
interface DiskStat { blocks: number; bfree: number; bavail: number; frsize: number; bsize: number }
type StatfsFn = (path: string) => DiskStat;
const realStatfs: StatfsFn = (path) => statfsSync(path) as unknown as DiskStat;

export function readDisks(mounts: string[] = ["/"], statfs: StatfsFn = realStatfs): DiskReading[] {
  return mounts.map((mount): DiskReading => {
    try {
      const stat = statfs(mount);
      const total = stat.blocks * stat.frsize;
      const free = stat.bavail * stat.frsize;
      return { mount, total_bytes: total, free_bytes: free, used_percent: total > 0 ? round(((total - free) / total) * 100) : null, reasons: {} };
    } catch {
      return { mount, total_bytes: null, free_bytes: null, used_percent: null, reasons: { mount_gone: "mount_gone" } };
    }
  });
}

// ---------- disk io ----------
export interface DiskIoCounter { device: string; read_sectors: number; write_sectors: number }

export function readDiskIo(path = "/proc/diskstats"): DiskIoCounter[] {
  const raw = text(path);
  if (raw === null) return [];
  const rows = raw.split("\n").map((line) => line.trim().split(/\s+/)).filter((f) => f.length > 9);
  const names = rows.map((f) => f[2]);
  return rows.filter((f) => {
    const name = f[2];
    if (/^(loop|ram|dm-|sr|nvme\d+n\d+p)/.test(name)) return false;
    return !names.some((other) => other !== name && name.startsWith(other) && /^(p?\d+)$/.test(name.slice(other.length)));
  }).map((f) => ({ device: f[2], read_sectors: Number(f[5]), write_sectors: Number(f[9]) }));
}

export interface DiskIoRate { device: string; read_bytes_per_second: number | null; write_bytes_per_second: number | null; reasons?: Reasons }
export function diskIoDelta(prev: DiskIoCounter[], curr: DiskIoCounter[], elapsed: number): DiskIoRate[] {
  const before = new Map(prev.map((d) => [d.device, d]));
  return curr.map((d) => {
    const old = before.get(d.device);
    if (!old || elapsed <= 0) return { device: d.device, read_bytes_per_second: null, write_bytes_per_second: null, reasons: { warming_up: "warming_up" } };
    return {
      device: d.device,
      read_bytes_per_second: Math.round(((d.read_sectors - old.read_sectors) * 512) / elapsed),
      write_bytes_per_second: Math.round(((d.write_sectors - old.write_sectors) * 512) / elapsed),
    };
  });
}

// ---------- network ----------
export interface NetCounter { name: string; rx_bytes_total: number; tx_bytes_total: number }

export function readNetwork(path = "/proc/net/dev"): NetCounter[] {
  const raw = text(path);
  if (raw === null) return [];
  return raw.split("\n").slice(2).map((line) => {
    const match = line.match(/^\s*([^:]+):\s*(.*)$/);
    if (!match) return null;
    const fields = match[2].trim().split(/\s+/);
    return { name: match[1], rx_bytes_total: Number(fields[0]), tx_bytes_total: Number(fields[8]) };
  }).filter((entry): entry is NetCounter => entry !== null && Number.isFinite(entry.rx_bytes_total) && Number.isFinite(entry.tx_bytes_total));
}

export interface NetRate extends NetCounter { down_bytes_per_second: number | null; up_bytes_per_second: number | null; reasons?: Reasons }
export function networkDelta(prev: NetCounter[], curr: NetCounter[], elapsed: number): NetRate[] {
  const before = new Map(prev.map((n) => [n.name, n]));
  return curr.map((n) => {
    const old = before.get(n.name);
    if (!old || elapsed <= 0) return { ...n, down_bytes_per_second: null, up_bytes_per_second: null, reasons: { warming_up: "warming_up" } };
    return {
      ...n,
      down_bytes_per_second: Math.round((n.rx_bytes_total - old.rx_bytes_total) / elapsed),
      up_bytes_per_second: Math.round((n.tx_bytes_total - old.tx_bytes_total) / elapsed),
    };
  });
}

export interface RouteReading { iface: string | null; gateway: string | null }
export function readDefaultRoute(path = "/proc/net/route"): RouteReading {
  const raw = text(path);
  if (raw === null) return { iface: null, gateway: null };
  for (const line of raw.split("\n").slice(1)) {
    const fields = line.trim().split(/\s+/);
    if (fields.length < 3 || fields[1] !== "00000000" || (parseInt(fields[3], 16) & 2) === 0) continue;
    const hex = fields[2].match(/../g);
    if (!hex) continue;
    const gateway = hex.reverse().map((byte) => parseInt(byte, 16)).join(".");
    return { iface: fields[0], gateway };
  }
  return { iface: null, gateway: null };
}

// ---------- gateway probe ----------
export type PingRunner = (argv: string[]) => Promise<{ stdout: string; code: number }>;
const realPing: PingRunner = async (argv) => {
  const proc = Bun.spawn(argv, { stdout: "pipe", stderr: "pipe" });
  const stdout = await new Response(proc.stdout).text();
  const code = await proc.exited;
  return { stdout, code };
};
export function parsePingTime(output: string): number | null {
  const direct = output.match(/time[=<]\s*([\d.]+)\s*ms/i);
  if (direct) return Number(direct[1]);
  const summary = output.match(/rtt[^=]*=\s*[\d.]+\/([\d.]+)\//i);
  return summary ? Number(summary[1]) : null;
}
export async function probeGateway(gateway: string | null, runner: PingRunner = realPing): Promise<{ ms: number | null; reason?: string }> {
  if (!gateway) return { ms: null, reason: "no_default_route" };
  try {
    const { stdout, code } = await runner(["ping", "-c", "1", "-W", "1", gateway]);
    if (code !== 0) return { ms: null, reason: "ping_timeout" };
    const ms = parsePingTime(stdout);
    return ms === null ? { ms: null, reason: "ping_unparseable" } : { ms };
  } catch {
    return { ms: null, reason: "ping_unavailable" };
  }
}

// ---------- processes ----------
export interface ProcEntry { pid: number; command: string; cpu_ticks: number; rss_bytes: number }
export interface TopProcess { pid: number; command: string; percent: number | null }

export function readProcesses(root = "/proc"): ProcEntry[] {
  let entries: string[];
  try { entries = readdirSync(root); } catch { return []; }
  const result: ProcEntry[] = [];
  for (const pid of entries) {
    if (!/^\d+$/.test(pid)) continue;
    try {
      const stat = readFileSync(join(root, pid, "stat"), "utf8");
      const close = stat.lastIndexOf(")");
      let command = stat.slice(stat.indexOf("(") + 1, close);
      if (!command) {
        try { command = readFileSync(join(root, pid, "status"), "utf8").match(/^Name:\s+(\S+)/m)?.[1] ?? ""; } catch { /* no status */ }
      }
      if (!command) continue;
      const fields = stat.slice(close + 2).trim().split(/\s+/);
      result.push({
        pid: Number(pid), command,
        cpu_ticks: Number(fields[11] ?? 0) + Number(fields[12] ?? 0),
        rss_bytes: Number(fields[21] ?? 0) * PAGE_SIZE,
      });
    } catch { /* unreadable or exited mid-scan: skipped, never zero-filled */ }
  }
  return result;
}

export function processDeltas(prev: ProcEntry[], curr: ProcEntry[], elapsed: number, totalMemoryBytes: number | null): { top_cpu: TopProcess[]; top_memory: TopProcess[]; ages: Reasons } {
  const before = new Map(prev.map((p) => [p.pid, p]));
  const ages: Reasons = {};
  if (prev.length === 0) ages.processes = "warming_up";
  const cpu: TopProcess[] = curr.map((p) => {
    const old = before.get(p.pid);
    const percent = old && elapsed > 0 ? round(((p.cpu_ticks - old.cpu_ticks) / (elapsed * USER_HZ)) * 100) : null;
    return { pid: p.pid, command: p.command, percent };
  }).sort((a, b) => (b.percent ?? -1) - (a.percent ?? -1)).slice(0, 5);
  const memory: TopProcess[] = curr.map((p) => ({
    pid: p.pid, command: p.command,
    percent: totalMemoryBytes !== null && totalMemoryBytes > 0 ? round((p.rss_bytes / totalMemoryBytes) * 100) : null,
  })).sort((a, b) => (b.percent ?? -1) - (a.percent ?? -1)).slice(0, 5);
  return { top_cpu: cpu, top_memory: memory, ages };
}

// ---------- temperatures ----------
export interface Temperature { label: string; celsius: number }
export function readTemperatures(base = "/sys/class/thermal"): { zones: Temperature[]; reason?: string } {
  let zones: string[];
  try { zones = readdirSync(base).filter((name) => /^thermal_zone\d+$/.test(name)); } catch { zones = []; }
  if (zones.length === 0) return { zones: [], reason: "no_thermal_zones" };
  const result: Temperature[] = [];
  for (const zone of zones) {
    const milli = number(join(base, zone, "temp"));
    if (milli === null) continue;
    result.push({ label: text(join(base, zone, "type")) ?? zone, celsius: round(milli / 1000) });
  }
  return result.length > 0 ? { zones: result } : { zones: [], reason: "no_thermal_zones" };
}