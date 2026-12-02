import { defineOxfmtConfig } from '@visorian/code-standards/oxfmt'

export default defineOxfmtConfig({
  ignore: [
    'dist/**',
    'diagrams/**',
    'skills/diagram-canvas/canvas.js',
    '.playwright-cli/**',
    'bun.lock',
  ],
})
