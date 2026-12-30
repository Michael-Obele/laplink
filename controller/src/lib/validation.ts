import * as v from 'valibot';

const reasons = v.record(v.string(), v.string());
const nullableNumber = v.nullable(v.number());

export const batterySchema = v.object({
	percent: v.nullable(v.number()),
	state: v.nullable(v.string()),
	plugged: v.nullable(v.boolean()),
	seconds_to_empty: v.nullable(v.number()),
	seconds_to_full: v.nullable(v.number()),
	health_percent: v.nullable(v.number()),
	cycles: v.nullable(v.number()),
	reasons
});

export const cpuSchema = v.object({
	percent: v.nullable(v.number()),
	per_core: v.array(v.nullable(v.number())),
	user_percent: v.nullable(v.number()),
	system_percent: v.nullable(v.number()),
	reasons
});

export const diskSchema = v.object({
	mount: v.string(),
	total_bytes: v.nullable(v.number()),
	free_bytes: v.nullable(v.number()),
	used_percent: v.nullable(v.number()),
	reasons
});

export const netSchema = v.object({
	name: v.string(),
	down_bytes_per_second: v.nullable(v.number()),
	up_bytes_per_second: v.nullable(v.number()),
	rx_bytes_total: v.nullable(v.number()),
	tx_bytes_total: v.nullable(v.number()),
	reasons: v.optional(reasons)
});

const processSchema = v.object({ pid: v.number(), command: v.string(), percent: v.nullable(v.number()) });

export const sftpSchema = v.object({
	enabled: v.boolean(),
	state: v.string(),
	port: v.number(),
	user: v.string(),
	sidecar: v.string(),
	fingerprint: v.string(),
	host_hint: v.nullable(v.string()),
	host_hint_reason: v.optional(v.string())
});

export const sampleFields = {
	v: v.number(),
	seq: v.number(),
	boot: v.string(),
	ts: v.number(),
	tick_seconds: v.number(),
	battery: batterySchema,
	cpu: cpuSchema,
	load: v.object({
		one: nullableNumber, five: nullableNumber, fifteen: nullableNumber,
		running: nullableNumber, total: nullableNumber, reasons: v.optional(reasons)
	}),
	memory: v.object({
		total_bytes: nullableNumber, available_bytes: nullableNumber, used_percent: nullableNumber,
		swap_total_bytes: nullableNumber, swap_free_bytes: nullableNumber, reasons: v.optional(reasons)
	}),
	disks: v.array(diskSchema),
	disk_io: v.array(v.object({
		device: v.string(), read_bytes_per_second: nullableNumber,
		write_bytes_per_second: nullableNumber, reasons: v.optional(reasons)
	})),
	network: v.array(netSchema),
	default_route: v.nullable(v.string()),
	gateway_ms: nullableNumber,
	gateway_reason: v.nullable(v.string()),
	processes: v.object({
		top_cpu: v.array(processSchema), top_memory: v.array(processSchema),
		age_seconds: v.number(), reason: v.nullable(v.string())
	}),
	temperatures: v.array(v.object({ label: v.string(), celsius: v.number() })),
	temperatures_reason: v.nullable(v.string()),
	uptime_seconds: nullableNumber,
	uptime_reason: v.nullable(v.string()),
	// Agent ages are seconds (numbers), unlike the per-field reason strings.
	ages: v.record(v.string(), v.number())
};

export const sampleSchema = v.object(sampleFields);

export const statusSchema = v.object({
	...sampleFields,
	agent: v.object({
		version: v.string(),
		uptime_seconds: v.number(),
		inhibitor: v.optional(v.object({
			enabled: v.boolean(), active: v.boolean(), reason: v.optional(v.string())
		})),
		sftp: v.optional(sftpSchema)
	}),
	sftp: v.optional(sftpSchema)
});

export const terminalFrameSchema = v.object({
	type: v.picklist(['opened', 'output', 'gap', 'exited', 'error']),
	session: v.optional(v.string()),
	cols: v.optional(v.number()),
	rows: v.optional(v.number()),
	data: v.optional(v.string()),
	dropped_bytes: v.optional(v.number()),
	code: v.optional(v.union([v.number(), v.null(), v.string()])),
	reason: v.optional(v.string()),
	message: v.optional(v.string())
});

export const speedtestEventSchema = v.object({
	type: v.literal('event'),
	event: v.literal('speedtest_result'),
	tool: v.optional(v.string()),
	download_mbps: v.optional(v.nullable(v.number())),
	upload_mbps: v.optional(v.nullable(v.number())),
	ping_ms: v.optional(v.nullable(v.number())),
	finished_ts: v.optional(v.number()),
	error: v.optional(v.string())
});

export function parseSample(value: unknown) {
	return v.safeParse(sampleSchema, value);
}
export function parseStatus(value: unknown) {
	return v.safeParse(statusSchema, value);
}
export function parseTerminalFrame(value: unknown) {
	return v.safeParse(terminalFrameSchema, value);
}
export function parseSpeedtestEvent(value: unknown) {
	return v.safeParse(speedtestEventSchema, value);
}