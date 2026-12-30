// Inline SVG markup for Material web component `icon` / `selectedIcon` attributes.
// M3 components take icon markup as HTML strings, not framework components.
// MD3 nav CSS forces `svg { fill: currentColor }`, which beats a presentation
// attribute, so the inline fill style keeps outline and filled variants distinct.
const svg = (body: string, filled = false): string =>
	`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="24" height="24" fill="${filled ? 'currentColor' : 'none'}" style="fill:${filled ? 'currentColor' : 'none'}" stroke="currentColor" stroke-width="${filled ? '1.5' : '2'}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;

export const icons = {
	home: svg('<path d="m3 10 9-7 9 7v10a1 1 0 0 1-1 1h-5v-7H9v7H4a1 1 0 0 1-1-1z"/>'),
	homeFilled: svg('<path d="m3 10 9-7 9 7v10a1 1 0 0 1-1 1h-5v-7H9v7H4a1 1 0 0 1-1-1z"/>', true),
	folder: svg('<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>'),
	folderFilled: svg('<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>', true),
	terminal: svg('<polyline points="4 17 10 11 4 5"/><line x1="12" y1="19" x2="20" y2="19"/>'),
	terminalFilled: svg('<rect x="2" y="3" width="20" height="18" rx="2"/><polyline points="7 10 10 13 7 16" stroke="var(--mtrl-sys-color-on-secondary-container)"/><line x1="13" y1="16" x2="17" y2="16" stroke="var(--mtrl-sys-color-on-secondary-container)"/>', true),
	power: svg('<path d="M12 3v9"/><path d="M18.4 6.6a9 9 0 1 1-12.8 0"/>'),
	powerFilled: svg('<circle cx="12" cy="13" r="9"/><path d="M12 3v8" stroke="var(--mtrl-sys-color-on-secondary-container)"/>', true),
	settings: svg('<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.9l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.9-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1-1.5 1.7 1.7 0 0 0-1.9.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.9 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1 1.7 1.7 0 0 0-.3-1.9l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.9.3H10a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.9-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.9V10a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>'),
	settingsFilled: svg('<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="3" fill="var(--mtrl-sys-color-on-secondary-container)"/>', true),
	more: svg('<circle cx="12" cy="5" r="1.5"/><circle cx="12" cy="12" r="1.5"/><circle cx="12" cy="19" r="1.5"/>'),
	back: svg('<path d="m15 18-6-6 6-6"/>'),
	pair: svg('<path d="M10 13a5 5 0 0 0 7.1 0l2.2-2.2a5 5 0 0 0-7.1-7.1L11 5"/><path d="M14 11a5 5 0 0 0-7.1 0l-2.2 2.2a5 5 0 0 0 7.1 7.1L13 19"/>'),
	devices: svg('<rect x="3" y="4" width="18" height="12" rx="2"/><line x1="8" y1="20" x2="16" y2="20"/><line x1="12" y1="16" x2="12" y2="20"/>'),
	speed: svg('<path d="M12 14 16 9"/><path d="M3.5 18a9 9 0 1 1 17 0"/><circle cx="12" cy="14" r="1.5"/>'),
	refresh: svg('<path d="M20 11a8 8 0 1 0-2 6.3"/><polyline points="20 4 20 11 13 11"/>'),
	battery: svg('<rect x="2" y="7" width="18" height="10" rx="2"/><path d="M22 11v2"/><path d="M11 10l-2 3h3l-2 3"/>'),
	arrowRight: svg('<path d="M5 12h14"/><path d="m13 6 6 6-6 6"/>'),
	folderUp: svg('<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><path d="M12 16V10"/><path d="m9 13 3-3 3 3"/>'),
	info: svg('<circle cx="12" cy="12" r="9"/><path d="M12 11v5"/><path d="M12 8h.01"/>'),
	check: svg('<polyline points="4 12 10 18 20 6"/>'),
	close: svg('<path d="M18 6 6 18"/><path d="m6 6 12 12"/>'),
	sun: svg('<circle cx="12" cy="12" r="4"/><path d="M12 2v2"/><path d="M12 20v2"/><path d="m4.9 4.9 1.4 1.4"/><path d="m17.7 17.7 1.4 1.4"/><path d="M2 12h2"/><path d="M20 12h2"/><path d="m6.3 17.7-1.4 1.4"/><path d="m19.1 4.9-1.4 1.4"/>'),
	moon: svg('<path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/>')
};

export type Destination = {
	href: string;
	label: string;
	icon: string;
	selectedIcon: string;
};

export const primaryDestinations: Destination[] = [
	{ href: '/', label: 'Dashboard', icon: icons.home, selectedIcon: icons.homeFilled },
	{ href: '/files', label: 'Files', icon: icons.folder, selectedIcon: icons.folderFilled },
	{ href: '/terminal', label: 'Terminal', icon: icons.terminal, selectedIcon: icons.terminalFilled },
	{ href: '/power', label: 'Power', icon: icons.power, selectedIcon: icons.powerFilled },
	{ href: '/settings', label: 'Settings', icon: icons.settings, selectedIcon: icons.settingsFilled }
];

export const moreDestinations: Destination[] = [
	{ href: '/pair', label: 'Pair device', icon: icons.pair, selectedIcon: icons.pair },
	{ href: '/devices', label: 'Devices', icon: icons.devices, selectedIcon: icons.devices },
	{ href: '/speedtest', label: 'Speed test', icon: icons.speed, selectedIcon: icons.speed }
];

export const allDestinations: Destination[] = [...primaryDestinations, ...moreDestinations];

export const pageTitles: Record<string, string> = {
	'/': 'Dashboard',
	'/files': 'Files',
	'/terminal': 'Terminal',
	'/power': 'Power',
	'/settings': 'Settings',
	'/pair': 'Pair device',
	'/devices': 'Devices',
	'/speedtest': 'Speed test'
};

export function titleFor(pathname: string): string {
	return pageTitles[pathname] ?? 'Laplink';
}
