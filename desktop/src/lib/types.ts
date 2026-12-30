export type Reasons = Record<string, string>;

export interface BatteryReading {
	percent: number | null;
	state: string | null;
	plugged: boolean | null;
	seconds_to_empty: number | null;
	seconds_to_full: number | null;
	health_percent: number | null;
	cycles: number | null;
	reasons: Reasons;
}

export interface CpuReading {
	percent: number | null;
	per_core: (number | null)[];
	user_percent: number | null;
	system_percent: number | null;
	reasons: Reasons;
}

export interface LoadReading {
	one: number | null;
	five: number | null;
	fifteen: number | null;
	running: number | null;
	total: number | null;
	reasons?: Reasons;
}

export interface MemoryReading {
	total_bytes: number | null;
	available_bytes: number | null;
	used_percent: number | null;
	swap_total_bytes: number | null;
	swap_free_bytes: number | null;
	reasons?: Reasons;
}

export interface DiskReading {
	mount: string;
	total_bytes: number | null;
	free_bytes: number | null;
	used_percent: number | null;
	reasons: Reasons;
}

export interface DiskIoReading {
	device: string;
	read_bytes_per_second: number | null;
	write_bytes_per_second: number | null;
	reasons?: Reasons;
}

export interface NetReading {
	name: string;
	down_bytes_per_second: number | null;
	up_bytes_per_second: number | null;
	rx_bytes_total: number | null;
	tx_bytes_total: number | null;
	reasons?: Reasons;
}

export interface TopProcess {
	pid: number;
	command: string;
	percent: number | null;
}

export interface Temperature {
	label: string;
	celsius: number;
}

export interface Sample {
	v: number;
	seq: number;
	boot: string;
	ts: number;
	tick_seconds: number;
	battery: BatteryReading;
	cpu: CpuReading;
	load: LoadReading;
	memory: MemoryReading;
	disks: DiskReading[];
	disk_io: DiskIoReading[];
	network: NetReading[];
	default_route: string | null;
	gateway_ms: number | null;
	gateway_reason: string | null;
	processes: { top_cpu: TopProcess[]; top_memory: TopProcess[]; age_seconds: number; reason: string | null };
	temperatures: Temperature[];
	temperatures_reason: string | null;
	uptime_seconds: number | null;
	uptime_reason: string | null;
	agent: { version: string; uptime_seconds: number };
	ages: Record<string, number>;
}

export interface SftpBlock {
	enabled: boolean;
	state: string;
	port: number;
	user: string;
	sidecar: string;
	fingerprint: string;
	host_hint: string | null;
	host_hint_reason?: string;
}

export interface InhibitorState {
	enabled: boolean;
	active: boolean;
	reason?: string;
}

export interface StatusSample extends Sample {
	sftp?: SftpBlock;
	agent: Sample['agent'] & { inhibitor?: InhibitorState; sftp?: SftpBlock };
}

export interface Device {
	id: string;
	name: string;
	state: string;
	scopes: string[];
	created_at: number;
	last_seen_at: number | null;
	revoked_at: number | null;
}

export interface FileEntry {
	name: string;
	type: 'dir' | 'file';
	size: number;
	mtime_ms: number;
}

export interface FileList {
	entries: FileEntry[];
	total_count: number;
	next_cursor: string | null;
	root_id: string;
}

export interface UploadState {
	id: string;
	root_id: string;
	path: string;
	total_bytes: number;
	received_ranges: number[];
	expires_at: number;
}

export interface SpeedtestResult {
	tool: string;
	download_mbps: number | null;
	upload_mbps: number | null;
	ping_ms: number | null;
	started_at: number;
	finished_at: number;
	error: string | null;
}
