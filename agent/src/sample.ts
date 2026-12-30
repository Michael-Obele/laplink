import { randomUUID } from "node:crypto";
import * as R from "./readers.ts";

export const SAMPLE_VERSION = 1;
export const AGENT_VERSION = "0.1.0";

export class Ring<T> {
  private items: T[] = [];
  constructor(readonly capacity: number) {}
  push(item: T): void {
    this.items.push(item);
    if (this.items.length > this.capacity) this.items.splice(0, this.items.length - this.capacity);
  }
  all(): T[] { return [...this.items]; }
  get size(): number { return this.items.length; }
}

export interface ReaderSet {
  cpu: typeof R.readCpuCounters;
  load: typeof R.readLoad;
  memory: typeof R.readMemory;
  disks: typeof R.readDisks;
  diskIo: typeof R.readDiskIo;
  network: typeof R.readNetwork;
  route: typeof R.readDefaultRoute;
  battery: typeof R.readBattery;
  temps: typeof R.readTemperatures;
  uptime: typeof R.readUptime;
  processes: typeof R.readProcesses;
  ping: typeof R.probeGateway;
}

const defaultReaders: ReaderSet = {
  cpu: R.readCpuCounters, load: R.readLoad, memory: R.readMemory, disks: R.readDisks,
  diskIo: R.readDiskIo, network: R.readNetwork, route: R.readDefaultRoute,
  battery: R.readBattery, temps: R.readTemperatures, uptime: R.readUptime,
  processes: R.readProcesses, ping: R.probeGateway,
};

export interface AssemblerOptions {
  tickSeconds?: number;
  capacity?: number;
  readers?: Partial<ReaderSet>;
  boot?: string;
  now?: () => number;
}

export interface Sample {
  v: number; seq: number; boot: string; ts: number; tick_seconds: number;
  battery: R.BatteryReading;
  cpu: { percent: number | null; per_core: (number | null)[]; user_percent: number | null; system_percent: number | null; reasons: R.Reasons };
  load: R.LoadReading;
  memory: R.MemoryReading;
  disks: R.DiskReading[];
  disk_io: R.DiskIoRate[];
  network: R.NetRate[];
  default_route: string | null;
  gateway_ms: number | null;
  gateway_reason: string | null;
  processes: { top_cpu: R.TopProcess[]; top_memory: R.TopProcess[]; age_seconds: number; reason: string | null };
  temperatures: R.Temperature[];
  temperatures_reason: string | null;
  uptime_seconds: number | null;
  uptime_reason: string | null;
  agent: { version: string; uptime_seconds: number };
  ages: Record<string, number>;
}

export class SampleAssembler {
  readonly boot: string;
  readonly ring: Ring<Sample>;
  private readonly readers: ReaderSet;
  private readonly tickSeconds: number;
  private readonly startedAt: number;
  private seq = 0;
  private latestSample: Sample | null = null;
  private prevCpu: R.CpuCounters | null = null;
  private prevIo: R.DiskIoCounter[] = [];
  private prevNet: R.NetCounter[] = [];
  private prevProc: R.ProcEntry[] = [];
  private battery: R.BatteryReading | null = null;
  private disks: R.DiskReading[] = [];
  private temps: R.Temperature[] = [];
  private tempsReason: string | null = "warming_up";
  private gateway: { ms: number | null; reason?: string } = { ms: null, reason: "warming_up" };
  private processes: { top_cpu: R.TopProcess[]; top_memory: R.TopProcess[]; reason: string | null } = { top_cpu: [], top_memory: [], reason: null };
  private lastSlow = -Infinity;
  private lastProbe = -Infinity;
  private lastProc = -Infinity;
  private lastTick: number | null = null;
  private ages: Record<string, number> = { battery: 0, disks: 0, temperatures: 0, processes: 0, gateway_ms: 0 };

  constructor(options: AssemblerOptions = {}) {
    this.boot = options.boot ?? randomUUID();
    this.tickSeconds = options.tickSeconds ?? 1;
    this.readers = { ...defaultReaders, ...options.readers };
    this.ring = new Ring(options.capacity ?? 3600);
    this.startedAt = (options.now ?? Date.now)();
  }

  tick(now: number = Date.now()): Sample {
    const seconds = (ms: number) => Math.max(0, Math.round(((now - ms) / 1000) * 10) / 10);
    if (this.battery === null || now - this.lastSlow >= 5000) {
      this.battery = this.readers.battery();
      // A mount that was already gone last refresh ages out after one tick.
      const previouslyGone = new Set(this.disks.filter((d) => d.reasons.mount_gone).map((d) => d.mount));
      this.disks = this.readers.disks().filter((d) => !(d.reasons.mount_gone && previouslyGone.has(d.mount)));
      const thermal = this.readers.temps();
      this.temps = thermal.zones;
      this.tempsReason = thermal.reason ?? null;
      this.lastSlow = now;
      this.ages.battery = 0; this.ages.disks = 0; this.ages.temperatures = 0;
    } else {
      this.ages.battery = seconds(this.lastSlow);
      this.ages.disks = this.ages.battery;
      this.ages.temperatures = this.ages.battery;
    }

    if (now - this.lastProc >= 10000) {
      const current = this.readers.processes();
      const total = this.readers.memory().total_bytes;
      const delta = R.processDeltas(this.prevProc, current, seconds(this.lastProc), total);
      this.processes = { top_cpu: delta.top_cpu, top_memory: delta.top_memory, reason: delta.ages.processes ?? null };
      this.prevProc = current;
      this.lastProc = now;
      this.ages.processes = 0;
    } else {
      this.ages.processes = seconds(this.lastProc);
    }

    const route = this.readers.route();
    if (now - this.lastProbe >= 10000) {
      this.lastProbe = now;
      this.ages.gateway_ms = 0;
      void this.readers.ping(route.gateway).then((result) => { this.gateway = result; });
    } else {
      this.ages.gateway_ms = seconds(this.lastProbe);
    }

    const cpuCounters = this.readers.cpu();
    let cpu: Sample["cpu"];
    if (cpuCounters === null) {
      cpu = { percent: null, per_core: [], user_percent: null, system_percent: null, reasons: { unavailable: "cpu_stat_unreadable" } };
    } else if (this.prevCpu === null) {
      cpu = { percent: null, per_core: [], user_percent: null, system_percent: null, reasons: { warming_up: "warming_up" } };
    } else {
      cpu = R.cpuDelta(this.prevCpu, cpuCounters);
    }
    this.prevCpu = cpuCounters;

    const elapsed = this.lastTick === null ? 0 : Math.max(0, (now - this.lastTick) / 1000);
    this.lastTick = now;
    const ioCounters = this.readers.diskIo();
    const diskIo = R.diskIoDelta(this.prevIo, ioCounters, elapsed);
    this.prevIo = ioCounters;

    const netCounters = this.readers.network();
    const network = R.networkDelta(this.prevNet, netCounters, elapsed);
    this.prevNet = netCounters;

    const uptime = this.readers.uptime();
    this.seq += 1;
    const sample: Sample = {
      v: SAMPLE_VERSION, seq: this.seq, boot: this.boot, ts: now, tick_seconds: this.tickSeconds,
      battery: this.battery!, cpu, load: this.readers.load(), memory: this.readers.memory(),
      disks: this.disks, disk_io: diskIo, network,
      default_route: route.iface, gateway_ms: this.gateway.ms, gateway_reason: this.gateway.ms === null ? (this.gateway.reason ?? "unavailable") : null,
      processes: {
        top_cpu: this.processes.top_cpu, top_memory: this.processes.top_memory,
        age_seconds: this.ages.processes, reason: this.processes.reason,
      },
      temperatures: this.temps, temperatures_reason: this.tempsReason,
      uptime_seconds: uptime?.uptime_seconds ?? null,
      uptime_reason: uptime ? null : "uptime_unreadable",
      agent: { version: AGENT_VERSION, uptime_seconds: Math.max(0, (now - this.startedAt) / 1000) },
      ages: { ...this.ages },
    };
    this.latestSample = sample;
    this.ring.push(sample);
    return sample;
  }

  latest(): Sample | null { return this.latestSample; }
  all(): Sample[] { return this.ring.all(); }
}