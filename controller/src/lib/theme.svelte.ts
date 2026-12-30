export type ThemeMode = 'dark' | 'light';

const KEY = 'laplink_theme_mode';

export const theme = $state<{ mode: ThemeMode }>({ mode: 'dark' });

export function applyTheme(mode: ThemeMode): void {
	theme.mode = mode;
	if (typeof document !== 'undefined') {
		const root = document.documentElement;
		// material styles/base-elements defines dark roles on
		// [data-theme=baseline][data-theme-mode=dark].
		root.dataset.theme = 'baseline';
		root.dataset.themeMode = mode;
		const meta = document.querySelector('meta[name="theme-color"]');
		if (meta) {
			const surface = getComputedStyle(root).getPropertyValue('--mtrl-sys-color-surface').trim();
			if (surface) meta.setAttribute('content', surface);
		}
	}
}

export function loadTheme(): ThemeMode {
	if (typeof localStorage === 'undefined') return 'dark';
	const stored = localStorage.getItem(KEY);
	const mode: ThemeMode = stored === 'light' ? 'light' : 'dark';
	applyTheme(mode);
	return mode;
}

export function saveTheme(mode: ThemeMode): void {
	if (typeof localStorage !== 'undefined') localStorage.setItem(KEY, mode);
	applyTheme(mode);
}
