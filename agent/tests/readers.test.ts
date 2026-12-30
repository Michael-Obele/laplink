import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  cpuDelta, diskIoDelta, networkDelta, parsePingTime, probeGateway,
  processDeltas, readBattery, readCpuCounters, readDefaultRoute, readDisks,
  readDiskIo, readLoad, readMemory, readNetwork, readProcesses, readTemperatures,
  readUptime,
} from "../src/readers.ts";

const dirs: string[] = [];
function fixture(): string {
  const dir = mkdtempSync(join(tmpdir(), "laplink-fixture-"));
  dirs.push(dir);
  return dir;
}
function put(dir: string, name: string, content: string): string {
  const path = join(dir, name);
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, content);
  return path;
}
afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

test("battery reads capacity, state and estimate from a fixture", () => {
  const dir = fixture();
  const bat = join(dir, "BAT0");
  mkdirSync(bat, { recursive: true });
  writeFileSync(join(bat, "capacity"), "57\n");
  writeFileSync(join(bat, "status"), "Discharging\n");
  writeFileSync(join(bat, "power_now"), "12540000\n");
  writeFileSync(join(bat, "energy_now"), "32892800\n");
  writeFileSync(join(bat, "energy_full"), "58216000\n");
  writeFileSync(join(bat, "cycle_count"), "0\n");
  const reading = readBattery(dir);
  expect(reading.percent).toBe(57);
  expect(reading.state).toBe("discharging");
  expect(reading.plugged).toBe(false);
  expect(reading.seconds_to_empty).toBe(Math.round((32892800 / 12540000) * 3600 * 10) / 10);
  expect(reading.seconds_to_full).toBeNull();
  expect(reading.reasons.seconds_to_full).toBe("estimate_unavailable");
  expect(reading.reasons.health_percent).toBe("health_unreadable");
});

test("charging battery gives time-to-full and a reason for null time-to-empty", () => {
  const dir = fixture();
  const bat = join(dir, "BAT0");
  mkdirSync(bat, { recursive: true });
  writeFileSync(join(bat, "capacity"), "40\n");
  writeFileSync(join(bat, "status"), "Charging\n");
  writeFileSync(join(bat, "power_now"), "10000000\n");
  writeFileSync(join(bat, "energy_now"), "20000000\n");
  writeFileSync(join(bat, "energy_full"), "50000000\n");
  const reading = readBattery(dir);
  expect(reading.plugged).toBe(true);
  expect(reading.seconds_to_full).toBe(10800);
  expect(reading.seconds_to_empty).toBeNull();
  expect(reading.reasons.seconds_to_empty).toBe("estimate_unavailable");
});

test("battery reports no_battery instead of an invented number", () => {
  const reading = readBattery(fixture());
  expect(reading.percent).toBeNull();
  expect(reading.reasons.no_battery).toBe("no_battery");
});

test("CPU percent and per-core percent come from two stat snapshots", () => {
  const dir = fixture();
  const first = put(dir, "stat-a", "cpu 100 10 30 860 0 0 0 0\ncpu0 10 1 3 86 0 0 0 0\n");
  const second = put(dir, "stat-b", "cpu 200 20 60 1720 0 0 0 0\ncpu0 20 2 6 172 0 0 0 0\n");
  const delta = cpuDelta(readCpuCounters(first)!, readCpuCounters(second)!);
  expect(delta.percent).toBe(14);
  expect(delta.per_core).toEqual([14]);
  expect(delta.user_percent).toBe(11);
  expect(delta.system_percent).toBe(3);
  expect(delta.reasons).toEqual({});
});

test("a core with no counter delta is null, never an invented zero", () => {
  const dir = fixture();
  const first = put(dir, "stat-a", "cpu 100 10 30 860 0 0 0 0\ncpu0 10 1 3 86 0 0 0 0\n");
  const second = put(dir, "stat-b", "cpu 200 20 60 1720 0 0 0 0\ncpu0 10 1 3 86 0 0 0 0\n");
  const delta = cpuDelta(readCpuCounters(first)!, readCpuCounters(second)!);
  expect(delta.percent).toBe(14);
  expect(delta.per_core).toEqual([null]);
});

test("load, memory and uptime parse real-shaped lines and name missing files", () => {
  const dir = fixture();
  const load = readLoad(put(dir, "loadavg", "1.34 1.19 1.10 2/4003 3470608\n"));
  expect(load).toEqual({ one: 1.34, five: 1.19, fifteen: 1.1, running: 2, total: 4003, reasons: {} });
  const memory = readMemory(put(dir, "meminfo", "MemTotal:       32234284 kB\nMemAvailable:   16676864 kB\nSwapTotal:       1000000 kB\nSwapFree:         500000 kB\n"));
  expect(memory.total_bytes).toBe(32234284 * 1024);
  expect(memory.available_bytes).toBe(16676864 * 1024);
  expect(memory.swap_total_bytes).toBe(1000000 * 1024);
  expect(memory.used_percent).toBe(Math.round(((32234284 - 16676864) / 32234284) * 1000) / 10);
  const uptime = readUptime(put(dir, "uptime", "1061481.99 3687137.85\n"))!;
  expect(uptime.uptime_seconds).toBe(1061481.99);
  expect(uptime.boot_time).toBeLessThanOrEqual(Date.now());
});

test("unreadable load, memory and uptime sources return nulls with reasons", () => {
  const dir = fixture();
  expect(readLoad(join(dir, "missing-load")).reasons.load).toBe("loadavg_unreadable");
  expect(readMemory(join(dir, "missing-mem")).reasons.memory).toBe("meminfo_unreadable");
  expect(readUptime(join(dir, "missing-uptime"))).toBeNull();
});

test("network rate and default route math", () => {
  const dir = fixture();
  const header = "Inter-|   Receive                                                |  Transmit\n face |bytes    packets errs drop fifo frame compressed multicast|bytes    packets errs drop fifo colls carrier compressed\n";
  const row = (rx: number, tx: number) => `    eth0: ${rx} 10 0 0 0 0 0 0 ${tx} 10 0 0 0 0 0 0 0\n`;
  const before = readNetwork(put(dir, "dev-a", header + row(1000, 500)));
  const after = readNetwork(put(dir, "dev-b", header + row(3000, 1500)));
  const rates = networkDelta(before, after, 2);
  expect(rates[0].down_bytes_per_second).toBe(1000);
  expect(rates[0].up_bytes_per_second).toBe(500);
  expect(rates[0].rx_bytes_total).toBe(3000);
  const route = readDefaultRoute(put(dir, "route", "Iface Destination Gateway Flags\nwlp0s20f3 00000000 0100A8C0 0003\n"));
  expect(route).toEqual({ iface: "wlp0s20f3", gateway: "192.168.0.1" });
});

test("disk io reports whole disks only and converts sectors to bytes", () => {
  const dir = fixture();
  const disks = (r: number, w: number) => [
    `   7       0 loop0 1 0 ${r} 1 0 0 ${w} 1 0 0 0 0 0 0 0 0`,
    ` 259       0 nvme0n1 10 0 ${r} 2 0 0 ${w} 3 0 0 0 0 0 0 0 0`,
    ` 259       1 nvme0n1p1 5 0 ${r} 1 0 0 ${w} 1 0 0 0 0 0 0 0 0`,
  ].join("\n") + "\n";
  const before = readDiskIo(put(dir, "a", disks(100, 50)));
  const after = readDiskIo(put(dir, "b", disks(200, 150)));
  expect(before.map((d) => d.device)).toEqual(["nvme0n1"]);
  const rates = diskIoDelta(before, after, 2);
  expect(rates[0].read_bytes_per_second).toBe(25600);
  expect(rates[0].write_bytes_per_second).toBe(25600);
});

test("disk space uses fake statfs and marks a vanished mount mount_gone", () => {
  const good = readDisks(["/mnt/ok"], () => ({ blocks: 100, frsize: 4096, bsize: 4096, bfree: 30, bavail: 25 }));
  expect(good[0].total_bytes).toBe(409600);
  expect(good[0].free_bytes).toBe(102400);
  expect(good[0].used_percent).toBe(75);
  const gone = readDisks(["/mnt/gone"], () => { throw new Error("ENOENT"); });
  expect(gone[0].reasons.mount_gone).toBe("mount_gone");
  expect(gone[0].total_bytes).toBeNull();
});

test("temperatures convert millidegrees; no zones gives a reason", () => {
  const dir = fixture();
  const thermal = join(dir, "thermal");
  mkdirSync(join(thermal, "thermal_zone0"), { recursive: true });
  mkdirSync(join(thermal, "thermal_zone1"), { recursive: true });
  writeFileSync(join(thermal, "thermal_zone0", "temp"), "40500\n");
  writeFileSync(join(thermal, "thermal_zone0", "type"), "TCPU\n");
  writeFileSync(join(thermal, "thermal_zone1", "temp"), "20000\n");
  writeFileSync(join(thermal, "thermal_zone1", "type"), "TMEM\n");
  expect(readTemperatures(thermal)).toEqual({ zones: [{ label: "TCPU", celsius: 40.5 }, { label: "TMEM", celsius: 20 }] });
  expect(readTemperatures(join(dir, "empty"))).toEqual({ zones: [], reason: "no_thermal_zones" });
});

test("process scan computes cpu and memory percentages from two snapshots", () => {
  const dir = fixture();
  const meminfo = "MemTotal:          8000 kB\n";
  const stat = (utime: number) => {
    const f = Array(22).fill("0");
    f[0] = "S"; f[11] = String(utime); f[21] = "1000";
    return `1 (bash) ${f.join(" ")}\n`;
  };
  put(dir, "meminfo", meminfo);
  mkdirSync(join(dir, "1"), { recursive: true });
  mkdirSync(join(dir, "999"), { recursive: true });
  mkdirSync(join(dir, "998"), { recursive: true });
  writeFileSync(join(dir, "998", "status"), "Name:\tghost\n");
  writeFileSync(join(dir, "1", "stat"), stat(100));
  const first = readProcesses(dir);
  writeFileSync(join(dir, "1", "stat"), stat(200));
  const second = readProcesses(dir);
  expect(first).toHaveLength(1);
  expect(second).toHaveLength(1);
  const delta = processDeltas(first, second, 1, 8000 * 1024);
  expect(delta.top_cpu[0]).toEqual({ pid: 1, command: "bash", percent: 100 });
  expect(delta.top_memory[0].percent).toBe(50);
  expect(delta.ages.processes).toBeUndefined();
  expect(processDeltas([], second, 1, 8000 * 1024).ages.processes).toBe("warming_up");
});

test("gateway probe parses ping output and names failures", async () => {
  expect(parsePingTime("rtt min/avg/max/mdev = 1.479/1.479/1.479/0.000 ms")).toBe(1.479);
  const ok = await probeGateway("192.168.0.1", async (argv) => {
    expect(argv).toEqual(["ping", "-c", "1", "-W", "1", "192.168.0.1"]);
    return { stdout: "64 bytes: time=2.5 ms", code: 0 };
  });
  expect(ok).toEqual({ ms: 2.5 });
  const failed = await probeGateway("192.168.0.1", async () => ({ stdout: "", code: 1 }));
  expect(failed).toEqual({ ms: null, reason: "ping_timeout" });
  expect(await probeGateway(null)).toEqual({ ms: null, reason: "no_default_route" });
});