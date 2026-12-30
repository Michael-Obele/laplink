import { plugin as shadcn } from '@shadcn/lint';
import tsParser from '@typescript-eslint/parser';
import svelteParser from 'svelte-eslint-parser';

export default [
	{
		ignores: ['build/**', '.svelte-kit/**', 'src/lib/components/ui/**', 'src-tauri/**']
	},
	{
		files: ['**/*.svelte'],
		languageOptions: {
			parser: svelteParser,
			parserOptions: { parser: tsParser }
		},
		plugins: { shadcn },
		settings: {
			shadcn: {
				ui: '$lib/components/ui',
				note: 'See desktop/DESIGN.md for Laplink Desktop tokens.'
			}
		},
		rules: {
			'shadcn/no-arbitrary-values': 'error',
			'shadcn/no-raw-colors': 'error',
			'shadcn/no-unknown-classes': 'error'
		}
	}
];
