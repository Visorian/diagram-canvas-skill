// oxlint type-checks only TypeScript files; vue-tsc types the components themselves.
declare module '*.vue' {
  import type { Component, VaporComponent } from 'vue'

  const component: Component & VaporComponent
  export default component
}
