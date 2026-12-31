import { defineConfig } from 'tsdown'

// The native assembly builds this private JavaScript plugin and its browser factory together.
// A package-local empty entry excludes it from DSH's generated-TypeScript workspace pass.
export default defineConfig({ entry: '', clean: false, plugins: [] })
