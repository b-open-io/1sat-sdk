import path from 'node:path'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'
import { electrobunViteAliases } from './.hutch/devkit/api/config/electrobun-vite'

export default defineConfig({
	plugins: [tailwindcss(), react()],
	root: 'src/mainview',
	resolve: {
		alias: [
			{ find: '@', replacement: path.resolve(__dirname, 'src/mainview') },
			...electrobunViteAliases(path.resolve(__dirname, '.hutch/devkit')),
		],
	},
	build: {
		outDir: '../../dist',
		emptyOutDir: true,
		minify: false,
	},
	server: {
		port: 5173,
		strictPort: true,
	},
})
