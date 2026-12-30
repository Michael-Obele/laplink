import { expect, test } from "bun:test";
import { Ring, SampleAssembler, type ReaderSet } from "../src/sample.ts";
import type { CpuCounters, NetCounter, DiskIoCounter, DiskReading, ProcEntry } from "../src/readers.ts";

const cpuA: CpuCounters = { total: [100, 10, 30, 860, 0, 0, 0, 0], cores: [[10, 1, 3, 86, 0, 0, 0, 0]] };
const cpuB: CpuCounters = { total: [200, 20, 60, 1720, 0, 0, 0, 0], cores: [[20, 2, 6, 172, 0, 0, 0, 0]] };
const netA: NetCounter[] = [{ name: "eth0", rx_bytes_total: 1000, tx_bytes_total: 500 }];
const netB: NetCounter[] = [{ name: "eth0", rx_bytes_total: 3000, tx_bytes_total: 1500 }];
const ioA: DiskIoCounter[] = [{ device: "nvme0n1", read_sectors: 100, write_sectors: 50 }];
const ioB: DiskIoCounter[] = [{ device: "nvme0n1", read_sectors: 200, write_sectors: 150 }];

function stubReaders(): ReaderSet {
  let cpu = 0, net = 0, io = 0;
  return {
    cpu: () => [cpuA, cpuB][cpu++] ?? cpuB,
    load: () => ({ one: 1.34, five: 1.19, fifteen: 1.1, running: 2, total: 4003, reasons: {} }),
    memory: () => ({ total_bytes: 1000, available_bytes: 500, used_percent: 50, swap_total_bytes: 100, swap_free_bytes: 50, reasons: {} }),
    disks: () => [{ mount: "/", total_bytes: 1000, free_bytes: 500, used_percent: 50, reasons: {} }],
    diskIo: () => [ioA, ioB][io++] ?? ioB,
    network: () => [netA, netB][net++] ?? netB,
    route: () => ({ iface: "eth0", gateway: "192.168.0.1" }),
    battery: () => ({ percent: 57, state: "discharging", plugged: false, seconds_to_empty: null, seconds_to_full: null, health_percent: null, cycles: null, reasons: {} }),
    temps: () => ({ zones: [{ label: "TCPU", celsius: 40.5 }] }),
    uptime: () => ({ uptime_seconds: 100, boot_time: 0 }),
    processes: (): ProcEntry[] => [{ pid: 1, command: "bash", cpu_ticks: 100, rss_bytes: 100 }],
    ping: async () => ({ ms: 1 }),
  };
}

test("ring keeps the newest samples and replays oldest first", () => {
  const ring = new Ring<number>(3);
  for (const n of [1, 2, 3, 4, 5]) ring.push(n);
  expect(ring.all()).toEqual([3, 4, 5]);
  expect(ring.size).toBe(3);
});

test("two ticks produce finite cpu, network and disk rates and a full sample shape", () => {
  const assembler = new SampleAssembler({ boot: "test-boot", tickSeconds: 1, capacity: 10, readers: stubReaders() });
  const first = assembler.tick(1000);
  const second = assembler.tick(2000);

  expect(first.cpu.percent).toBeNull();
  expect(first.cpu.reasons.warming_up).toBe("warming_up");
  expect(first.network[0].down_bytes_per_second).toBeNull();
  expect(first.processes.top_cpu[0].percent).toBeNull();
  expect(first.processes.reason).toBe("warming_up");
  expect(first.processes.age_seconds).toBe(0);
  expect(second.processes.age_seconds).toBe(1);
  expect(second.processes.reason).toBe("warming_up");
  expect(first.seq).toBe(1);
  expect(second.seq).toBe(2);
  expect(second.boot).toBe("test-boot");
  expect(second.ts).toBe(2000);
  expect(second.tick_seconds).toBe(1);
  expect(second.cpu.percent).toBe(14);
  expect(second.cpu.per_core).toEqual([14]);
  expect(second.network[0].down_bytes_per_second).toBe(2000);
  expect(second.network[0].up_bytes_per_second).toBe(1000);
  expect(second.disk_io[0].read_bytes_per_second).toBe(51200);
  expect(second.disk_io[0].write_bytes_per_second).toBe(51200);
  expect(second.battery.percent).toBe(57);
  expect(second.temperatures).toEqual([{ label: "TCPU", celsius: 40.5 }]);
  expect(second.default_route).toBe("eth0");

  const expected = ["v", "seq", "boot", "ts", "tick_seconds", "battery", "cpu", "load", "memory", "disks", "disk_io", "network", "default_route", "gateway_ms", "gateway_reason", "processes", "temperatures", "temperatures_reason", "uptime_seconds", "uptime_reason", "agent", "ages"];
  for (const key of expected) expect(key in second).toBe(true);
  expect(Object.keys(second)).toHaveLength(expected.length);
  expect(assembler.all()).toEqual([first, second]);
  expect(assembler.latest()).toBe(second);
});

test("a vanished mount stays for one tick then ages out of the sample", () => {
  const readers = stubReaders();
  let call = 0;
  readers.disks = (): DiskReading[] => {
    call += 1;
    return call === 1
      ? [{ mount: "/gone", total_bytes: 100, free_bytes: 50, used_percent: 50, reasons: {} }]
      : [{ mount: "/gone", total_bytes: null, free_bytes: null, used_percent: null, reasons: { mount_gone: "mount_gone" } }];
  };
  const assembler = new SampleAssembler({ boot: "b", capacity: 10, readers });
  const first = assembler.tick(1000);
  const second = assembler.tick(6000);
  const third = assembler.tick(11000);
  expect(first.disks[0].reasons).toEqual({});
  expect(second.disks[0].reasons.mount_gone).toBe("mount_gone");
  expect(third.disks).toEqual([]);
});

test("a fresh process scan clears the warming_up reason", () => {
  const assembler = new SampleAssembler({ boot: "b", capacity: 10, readers: stubReaders() });
  const first = assembler.tick(1000);
  const second = assembler.tick(11000);
  expect(first.processes.reason).toBe("warming_up");
  expect(second.processes.reason).toBeNull();
  expect(second.processes.age_seconds).toBe(0);
  expect(second.processes.top_cpu[0].percent).toBe(0);
});

test("ring capacity from config bounds replay", () => {
  const assembler = new SampleAssembler({ boot: "b", capacity: 2, readers: stubReaders() });
  assembler.tick(1000); assembler.tick(2000); assembler.tick(3000);
  expect(assembler.all().map((s) => s.seq)).toEqual([2, 3]);
});