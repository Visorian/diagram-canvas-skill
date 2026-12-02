import { defineOxlintConfig } from '@visorian/code-standards/oxlint'

export default defineOxlintConfig({
  nuxt: false,
  ignore: ['skills/diagram-canvas/canvas.js'],
})
