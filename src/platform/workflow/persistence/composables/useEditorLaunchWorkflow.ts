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

const SHARE_SLUG_RE = /^[A-Za-z0-9_-]{8,64}$/

export function readShareSlugFromSearch(search: string): string | null {
  if (!search) return null
  try {
    const params = new URLSearchParams(search)
    const raw = params.get('share')?.trim() ?? ''
    return SHARE_SLUG_RE.test(raw) ? raw : null
  } catch {
    return null
  }
}

function stripShareParamFromLocation(): void {
  try {
    const current = new URL(window.location.href)
    if (!current.searchParams.has('share')) return
    current.searchParams.delete('share')
    window.history.replaceState(
      window.history.state,
      '',
      `${current.pathname}${current.search}${current.hash}`
    )
  } catch {
    // Ignore history errors in restricted frames
  }
}

function failedLaunch(cause: unknown): 'failed' {
  reportError(cause, {
    errorType: 'error_loading_editor_launch',
    surface: 'graph'
  })
  return 'failed'
}

async function loadWorkflowObjectIntoCanvas(
  rawWorkflow: Record<string, unknown>,
  label: string
): Promise<'loaded' | 'failed'> {
  const app = useApp()
  if (app.isApiJson(rawWorkflow)) {
    await app.loadApiJson(rawWorkflow, label)
    return 'loaded'
  }
  const validated: ComfyWorkflowJSON | null = await validateComfyWorkflow(
    rawWorkflow,
    (message) => {
      failedLaunch(new Error(message))
    }
  )
  if (!validated) return 'failed'
  await app.loadGraphData(validated, true, true, label)
  return 'loaded'
}

export function useEditorLaunchWorkflow() {
  async function loadSharedWorkflowBySlug(
    shareId: string
  ): Promise<'loaded' | 'failed'> {
    try {
      const response = await api.fetchApi(
        `/workflows/published/${encodeURIComponent(shareId)}`,
        { cache: 'no-store' }
      )
      if (!response.ok) {
        await response.body?.cancel().catch(() => undefined)
        return failedLaunch(`Shared workflow load refused (${response.status})`)
      }
      const raw: unknown = await response.json()
      if (!isPlainObject(raw)) {
        return failedLaunch('Invalid shared workflow payload')
      }
      const workflowCandidate = isPlainObject(raw['workflow_json'])
        ? raw['workflow_json']
        : isPlainObject(raw['workflow'])
          ? raw['workflow']
          : null
      if (!workflowCandidate) {
        return failedLaunch('Shared workflow payload missing workflow_json')
      }
      const label =
        typeof raw['name'] === 'string' && raw['name'].trim().length > 0
          ? raw['name']
          : typeof raw['label'] === 'string' && raw['label'].trim().length > 0
            ? raw['label']
            : 'Shared workflow'
      const outcome = await loadWorkflowObjectIntoCanvas(
        workflowCandidate,
        label
      )
      if (outcome === 'loaded') {
        stripShareParamFromLocation()
      }
      return outcome
    } catch (cause) {
      return failedLaunch(cause)
    }
  }

  async function loadEditorLaunchWorkflow(): Promise<
    'not-present' | 'loaded' | 'failed'
  > {
    if (window.name.startsWith('eds_')) {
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
        if (parsed.launch) {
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
          if (rawWorkflow) {
            return await loadWorkflowObjectIntoCanvas(
              rawWorkflow,
              parsed.launch.label ?? 'Launch workflow'
            )
          }
        }
      } catch (cause) {
        return failedLaunch(cause)
      }
    }

    const shareId = readShareSlugFromSearch(window.location.search)
    if (shareId) {
      return await loadSharedWorkflowBySlug(shareId)
    }
    return 'not-present'
  }

  return { loadEditorLaunchWorkflow }
}
