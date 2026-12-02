<script lang="ts">
import { computed, inject } from 'vue'
import type { ComputedRef, InjectionKey } from 'vue'

import type { QuestionTag } from './diagram/format'

// Question tags of the open diagram, provided by the app.
export const tagsKey: InjectionKey<ComputedRef<QuestionTag[]>> = Symbol('tags')
export const tagOption = ({ name, color }: QuestionTag) => ({ value: name, label: name, color })

// Whether the diagram has question tags to choose from; show the select only then.
export function useHasTags(): ComputedRef<boolean> {
  const tags = inject(tagsKey)
  return computed(() => (tags?.value.length ?? 0) > 0)
}
</script>

<script setup lang="ts">
import SelectMenu from './SelectMenu.vue'

// An empty string means no tag.
const model = defineModel<string>({ required: true })
const tags = inject(tagsKey)
const options = computed(() => [
  { value: '', label: 'No tag' },
  ...(tags?.value ?? []).map((tag) => tagOption(tag)),
])
</script>

<template>
  <SelectMenu v-model="model" label="Question tag" :options />
</template>
