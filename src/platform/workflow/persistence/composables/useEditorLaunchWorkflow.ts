import type { ComfyWorkflowJSON } from '@comfyorg/graph-model/workflowSchema'
import { validateComfyWorkflow } from '@comfyorg/graph-model/workflowSchema'
import { reportError } from '@comfyorg/telemetry/reportError'

import { useWorkflowService } from '@/platform/workflow/core/services/workflowService'
import { useWorkflowStore } from '@/platform/workflow/management/stores/workflowStore'
import { api } from '@/scripts/api'
import { useApp } from '@/scripts/appInstance'

interface EditorLaunchWorkflowPayload {
  label: string | null
  workflow?: Record<string, unknown>
  saved_workflow?: { path: string }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value))
    return false
  const proto: unknown = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

function isSafeSavedWorkflowPath(path: unknown): path is string {
  if (typeof path !== 'string' || path.length === 0 || path.length > 2048)
    return false
  if (!path.startsWith('workflows/') || !/\.json$/i.test(path)) return false
  if (path.includes('\\')) return false
  for (let i = 0; i < path.length; i++) {
    const code = path.charCodeAt(i)
    if (code < 32 || code === 127) return false
  }
  return path
    .split('/')
    .every((part) => part.length > 0 && part !== '.' && part !== '..')
}

function parseEditorLaunchPayload(
  raw: unknown
): { ok: true; launch: EditorLaunchWorkflowPayload | null } | { ok: false } {
  if (!isPlainObject(raw) || !Object.hasOwn(raw, 'launch')) return { ok: false }
  const launch = raw['launch']
  if (launch === null) return { ok: true, launch: null }
  if (!isPlainObject(launch)) return { ok: false }
  const label = launch['label']
  if (label !== null && typeof label !== 'string') return { ok: false }

  const hasWorkflow = Object.hasOwn(launch, 'workflow')
  const hasSaved = Object.hasOwn(launch, 'saved_workflow')
  if (hasWorkflow === hasSaved) return { ok: false }

  if (hasSaved) {
    const saved = launch['saved_workflow']
    if (
      !isPlainObject(saved) ||
      Object.getOwnPropertyNames(saved).length !== 1 ||
      !isSafeSavedWorkflowPath(saved['path'])
    ) {
      return { ok: false }
    }
    return {
      ok: true,
      launch: { label, saved_workflow: { path: saved['path'] } }
    }
  }

  const workflow = launch['workflow']
  if (!isPlainObject(workflow)) return { ok: false }
  return { ok: true, launch: { label, workflow } }
}

function failedLaunch(cause: unknown): 'failed' {
  reportError(cause, {
    errorType: 'error_loading_editor_launch',
    surface: 'graph'
  })
  return 'failed'
}

export function useEditorLaunchWorkflow() {
  async function loadEditorLaunchWorkflow(): Promise<
    'not-present' | 'loaded' | 'failed'
  > {
    if (!window.name.startsWith('eds_')) return 'not-present'
    try {
      const response = await api.fetchApi(
        `/editor-launch?client_id=${encodeURIComponent(window.name)}`,
        { cache: 'no-store' }
      )
      if (!response.ok) {
        await response.body?.cancel().catch(() => undefined)
        return failedLaunch(`Editor launch refused (${response.status})`)
      }
      const raw: unknown = await response.json()
      const parsed = parseEditorLaunchPayload(raw)
      if (!parsed.ok) return failedLaunch('Invalid editor launch payload')
      if (!parsed.launch) return 'not-present'

      if (parsed.launch.saved_workflow) {
        const store = useWorkflowStore()
        await store.syncWorkflows()
        const workflow = store.getWorkflowByPath(
          parsed.launch.saved_workflow.path
        )
        if (!workflow)
          return failedLaunch('Selected saved workflow is unavailable')
        return (await useWorkflowService().openWorkflow(workflow, {
          force: true
        }))
          ? 'loaded'
          : failedLaunch('Selected saved workflow could not be opened')
      }

      const rawWorkflow = parsed.launch.workflow
      if (!rawWorkflow) return 'not-present'
      const app = useApp()
      if (app.isApiJson(rawWorkflow)) {
        await app.loadApiJson(
          rawWorkflow,
          parsed.launch.label ?? 'Launch workflow'
        )
        return 'loaded'
      }
      const validated: ComfyWorkflowJSON | null = await validateComfyWorkflow(
        rawWorkflow,
        (message) => {
          failedLaunch(new Error(message))
        }
      )
      if (!validated) return 'failed'
      await app.loadGraphData(
        validated,
        true,
        true,
        parsed.launch.label ?? 'Launch workflow'
      )
      return 'loaded'
    } catch (cause) {
      return failedLaunch(cause)
    }
  }

  return { loadEditorLaunchWorkflow }
}
