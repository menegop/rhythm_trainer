import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// The app is a single static page. Relative asset URLs work on GitHub Pages
// project sites, user sites, custom domains and local static hosting.
export default defineConfig({
  base: './',
  plugins: [react()],
})
