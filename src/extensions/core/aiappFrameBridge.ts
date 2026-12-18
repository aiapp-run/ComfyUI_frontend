import type { ComfyWorkflowJSON } from '@comfyorg/graph-model/workflowSchema'
import { validateComfyWorkflow } from '@comfyorg/graph-model/workflowSchema'
import { watch } from 'vue'

import { setActiveLocale } from '@/i18n'
import { useSettingStore } from '@/platform/settings/settingStore'
import { api } from '@/scripts/api'
import { useApp } from '@/scripts/appInstance'
import { useBootstrapStore } from '@/stores/bootstrapStore'

export const FRAME_PROTOCOL = 'comfy-frame/1'

const ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/
const POLLUTION_KEYS = new Set(['__proto__', 'constructor', 'prototype'])
const POLLUTION_SCAN_DEPTH = 4

export type FrameTheme = 'light' | 'dark'
export type FrameLocale = 'en' | 'zh'
export type FrameStatusPhase = 'idle' | 'running' | 'error'

export type WorkflowOpenSource =
  | { readonly kind: 'task'; readonly taskId: string }
  | { readonly kind: 'published'; readonly slug: string }

export type HostToFrameMessage =
  | {
      readonly protocol: typeof FRAME_PROTOCOL
      readonly type: 'sync-theme'
      readonly theme: FrameTheme
    }
  | {
      readonly protocol: typeof FRAME_PROTOCOL
      readonly type: 'sync-locale'
      readonly locale: FrameLocale
    }
  | {
      readonly protocol: typeof FRAME_PROTOCOL
      readonly type: 'ping'
      readonly nonce: string
    }
  | {
      readonly protocol: typeof FRAME_PROTOCOL
      readonly type: 'openWorkflow'
      readonly requestId: string
      readonly source: WorkflowOpenSource
    }

export type FrameToHostMessage =
  | { readonly protocol: typeof FRAME_PROTOCOL; readonly type: 'ready' }
  | {
      readonly protocol: typeof FRAME_PROTOCOL
      readonly type: 'status'
      readonly phase: FrameStatusPhase
      readonly detail?: string
    }
  | {
      readonly protocol: typeof FRAME_PROTOCOL
      readonly type: 'pong'
      readonly nonce: string
    }
  | {
      readonly protocol: typeof FRAME_PROTOCOL
      readonly type: 'workflowOpened'
      readonly requestId: string
    }
  | {
      readonly protocol: typeof FRAME_PROTOCOL
      readonly type: 'workflowOpenFailed'
      readonly requestId: string
      readonly code: string
    }

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function isPolluted(value: unknown, depth: number): boolean {
  if (
    depth > POLLUTION_SCAN_DEPTH ||
    value === null ||
    typeof value !== 'object'
  )
    return false
  for (const key of Object.getOwnPropertyNames(value)) {
    if (POLLUTION_KEYS.has(key)) return true
  }
  for (const nested of Object.values(value)) {
    if (isPolluted(nested, depth + 1)) return true
  }
  return false
}

export function resolveParentOrigin(
  referrer: string,
  ancestorOrigins?: ArrayLike<string> | null
): string | null {
  if (ancestorOrigins && ancestorOrigins.length > 0) {
    const first = ancestorOrigins[0]
    if (typeof first === 'string' && first.trim().length > 0) {
      try {
        const parsed = new URL(first.trim())
        if (
          (parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
          parsed.origin &&
          parsed.origin !== 'null'
        ) {
          return parsed.origin
        }
      } catch {
        // Fall through to referrer check
      }
    }
  }
  const trimmed = referrer.trim()
  if (!trimmed) return null
  try {
    const parsed = new URL(trimmed)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null
    if (!parsed.origin || parsed.origin === 'null') return null
    return parsed.origin
  } catch {
    return null
  }
}

export function parseHostToFrameMessage(
  input: unknown
): HostToFrameMessage | null {
  if (!isPlainRecord(input) || isPolluted(input, 0)) return null
  if (input['protocol'] !== FRAME_PROTOCOL) return null
  const type = input['type']
  switch (type) {
    case 'ping': {
      const nonce = input['nonce']
      return typeof nonce === 'string' && nonce.length > 0
        ? { protocol: FRAME_PROTOCOL, type: 'ping', nonce }
        : null
    }
    case 'sync-theme': {
      const theme = input['theme']
      return theme === 'light' || theme === 'dark'
        ? { protocol: FRAME_PROTOCOL, type: 'sync-theme', theme }
        : null
    }
    case 'sync-locale': {
      const locale = input['locale']
      return locale === 'en' || locale === 'zh'
        ? { protocol: FRAME_PROTOCOL, type: 'sync-locale', locale }
        : null
    }
    case 'openWorkflow': {
      const requestId = input['requestId']
      const source = input['source']
      if (typeof requestId !== 'string' || !ID_PATTERN.test(requestId))
        return null
      if (!isPlainRecord(source)) return null
      if (
        source['kind'] === 'task' &&
        typeof source['taskId'] === 'string' &&
        ID_PATTERN.test(source['taskId'])
      ) {
        return {
          protocol: FRAME_PROTOCOL,
          type: 'openWorkflow',
          requestId,
          source: { kind: 'task', taskId: source['taskId'] }
        }
      }
      if (
        source['kind'] === 'published' &&
        typeof source['slug'] === 'string' &&
        ID_PATTERN.test(source['slug'])
      ) {
        return {
          protocol: FRAME_PROTOCOL,
          type: 'openWorkflow',
          requestId,
          source: { kind: 'published', slug: source['slug'] }
        }
      }
      return null
    }
    default:
      return null
  }
}

function extractWorkflowCandidate(
  payload: unknown,
  taskId?: string
): { workflow: Record<string, unknown>; label?: string } | null {
  if (!isPlainRecord(payload)) return null
  const label =
    typeof payload['label'] === 'string'
      ? payload['label']
      : typeof payload['name'] === 'string'
        ? payload['name']
        : undefined
  const publishedWorkflow = isPlainRecord(payload['workflow_json'])
    ? payload['workflow_json']
    : isPlainRecord(payload['workflow'])
      ? payload['workflow']
      : null
  if (publishedWorkflow) {
    return {
      workflow: publishedWorkflow,
      ...(label !== undefined ? { label } : {})
    }
  }
  if (taskId && isPlainRecord(payload[taskId])) {
    const entry = payload[taskId]
    const prompt = entry['prompt']
    if (Array.isArray(prompt)) {
      const extra = prompt[3]
      if (
        isPlainRecord(extra) &&
        isPlainRecord(extra['extra_pnginfo']) &&
        isPlainRecord(extra['extra_pnginfo']['workflow'])
      ) {
        return { workflow: extra['extra_pnginfo']['workflow'] }
      }
      if (isPlainRecord(prompt[2]) && Object.keys(prompt[2]).length > 0) {
        return { workflow: prompt[2] }
      }
    }
  }
  if (Array.isArray(payload['nodes']) || useApp().isApiJson(payload)) {
    return { workflow: payload }
  }
  return null
}

export interface FrameBridgeEnvironment {
  readonly parentWindow: {
    postMessage(message: FrameToHostMessage, targetOrigin: string): void
  }
  readonly eventTarget: Pick<Window, 'addEventListener' | 'removeEventListener'>
  readonly referrer: string
  readonly ancestorOrigins?: ArrayLike<string> | null
  readonly setTheme?: (theme: FrameTheme) => Promise<void> | void
  readonly setLocale?: (locale: FrameLocale) => Promise<unknown> | void
  readonly fetchApi?: (route: string, init?: RequestInit) => Promise<Response>
  readonly loadGraph?: (
    workflow: Record<string, unknown>,
    label?: string
  ) => Promise<boolean>
}

export function installAiappFrameBridge(
  env?: Partial<FrameBridgeEnvironment>
): () => void {
  if (typeof window === 'undefined' && !env) return () => undefined
  const hostWindow = env?.eventTarget ?? window
  const parentWindow = env?.parentWindow ?? window.parent
  if (parentWindow === window && !env?.parentWindow) return () => undefined

  let lockedParentOrigin = resolveParentOrigin(
    env?.referrer ?? document.referrer,
    env?.ancestorOrigins !== undefined
      ? env.ancestorOrigins
      : window.location.ancestorOrigins
  )

  const post = (message: FrameToHostMessage): void => {
    if (!lockedParentOrigin) return
    parentWindow.postMessage(message, lockedParentOrigin)
  }

  const applyTheme =
    env?.setTheme ??
    (async (theme: FrameTheme) => {
      await useSettingStore().set(
        'Comfy.ColorPalette',
        theme === 'light' ? 'light' : 'dark'
      )
    })

  const applyLocale =
    env?.setLocale ??
    (async (locale: FrameLocale) => {
      const resolved = await setActiveLocale(locale)
      const settingStore = useSettingStore()
      if (settingStore.get('Comfy.Locale') !== resolved) {
        await settingStore.set('Comfy.Locale', resolved)
      }
    })

  const fetchEndpoint =
    env?.fetchApi ??
    ((route: string, init?: RequestInit) => api.fetchApi(route, init))

  const loadIntoCanvas =
    env?.loadGraph ??
    (async (workflow: Record<string, unknown>, label?: string) => {
      const app = useApp()
      if (app.isApiJson(workflow)) {
        await app.loadApiJson(workflow, label ?? 'Workflow')
        return true
      }
      const validated: ComfyWorkflowJSON | null = await validateComfyWorkflow(
        workflow,
        () => undefined
      )
      if (!validated) return false
      await app.loadGraphData(validated, true, true, label ?? 'Workflow')
      return true
    })

  const handleOpenWorkflow = async (
    requestId: string,
    source: WorkflowOpenSource
  ): Promise<void> => {
    const route =
      source.kind === 'published'
        ? `/workflows/published/${encodeURIComponent(source.slug)}`
        : `/history/${encodeURIComponent(source.taskId)}`
    try {
      const response = await fetchEndpoint(route, { cache: 'no-store' })
      if (!response.ok) {
        await response.body?.cancel().catch(() => undefined)
        const code =
          response.status === 401
            ? 'unauthorized'
            : response.status === 404
              ? 'not_found'
              : 'load_failed'
        post({
          protocol: FRAME_PROTOCOL,
          type: 'workflowOpenFailed',
          requestId,
          code
        })
        return
      }
      const raw: unknown = await response.json()
      if (
        source.kind === 'task' &&
        isPlainRecord(raw) &&
        !Object.hasOwn(raw, source.taskId)
      ) {
        post({
          protocol: FRAME_PROTOCOL,
          type: 'workflowOpenFailed',
          requestId,
          code: 'not_found'
        })
        return
      }
      const candidate = extractWorkflowCandidate(
        raw,
        source.kind === 'task' ? source.taskId : undefined
      )
      if (!candidate) {
        post({
          protocol: FRAME_PROTOCOL,
          type: 'workflowOpenFailed',
          requestId,
          code: 'invalid_workflow'
        })
        return
      }
      const loaded = await loadIntoCanvas(candidate.workflow, candidate.label)
      if (!loaded) {
        post({
          protocol: FRAME_PROTOCOL,
          type: 'workflowOpenFailed',
          requestId,
          code: 'invalid_workflow'
        })
        return
      }
      post({
        protocol: FRAME_PROTOCOL,
        type: 'workflowOpened',
        requestId
      })
    } catch {
      post({
        protocol: FRAME_PROTOCOL,
        type: 'workflowOpenFailed',
        requestId,
        code: 'load_failed'
      })
    }
  }

  const onMessage = (event: MessageEvent): void => {
    if (event.source !== parentWindow) return
    const msg = parseHostToFrameMessage(event.data)
    if (!msg) return
    if (lockedParentOrigin === null) {
      const candidateOrigin = resolveParentOrigin(event.origin)
      if (!candidateOrigin) return
      lockedParentOrigin = candidateOrigin
      post({ protocol: FRAME_PROTOCOL, type: 'ready' })
    } else if (event.origin !== lockedParentOrigin) {
      return
    }
    switch (msg.type) {
      case 'ping':
        post({ protocol: FRAME_PROTOCOL, type: 'pong', nonce: msg.nonce })
        return
      case 'sync-theme':
        void Promise.resolve(applyTheme(msg.theme)).catch(() => undefined)
        return
      case 'sync-locale':
        void Promise.resolve(applyLocale(msg.locale)).catch(() => undefined)
        return
      case 'openWorkflow':
        void handleOpenWorkflow(msg.requestId, msg.source)
        return
    }
  }

  const onUnauthorized = (): void => {
    post({
      protocol: FRAME_PROTOCOL,
      type: 'status',
      phase: 'error',
      detail: 'unauthorized'
    })
  }

  const onExecuting = (event: CustomEvent<unknown>): void => {
    post({
      protocol: FRAME_PROTOCOL,
      type: 'status',
      phase:
        typeof event.detail === 'string' && event.detail.length > 0
          ? 'running'
          : 'idle'
    })
  }

  const onExecutionSuccess = (): void => {
    post({ protocol: FRAME_PROTOCOL, type: 'status', phase: 'idle' })
  }

  const onExecutionError = (): void => {
    post({
      protocol: FRAME_PROTOCOL,
      type: 'status',
      phase: 'error',
      detail: 'execution_error'
    })
  }

  hostWindow.addEventListener('message', onMessage)
  hostWindow.addEventListener('aiapp:unauthorized', onUnauthorized)
  api.addCustomEventListener('executing', onExecuting)
  api.addCustomEventListener('execution_success', onExecutionSuccess)
  api.addCustomEventListener('execution_error', onExecutionError)

  let stopStartupWatch: (() => void) | undefined
  try {
    const bootstrapStore = useBootstrapStore()
    stopStartupWatch = watch(
      () => bootstrapStore.startupFailure,
      (failure) => {
        if (failure) {
          post({
            protocol: FRAME_PROTOCOL,
            type: 'status',
            phase: 'error',
            detail: 'editor_startup_failed'
          })
        }
      },
      { immediate: true }
    )
  } catch {
    // Pinia may not be active in isolated unit tests
  }

  const dispose = (): void => {
    hostWindow.removeEventListener('message', onMessage)
    hostWindow.removeEventListener('aiapp:unauthorized', onUnauthorized)
    hostWindow.removeEventListener('pagehide', dispose)
    api.removeCustomEventListener('executing', onExecuting)
    api.removeCustomEventListener('execution_success', onExecutionSuccess)
    api.removeCustomEventListener('execution_error', onExecutionError)
    stopStartupWatch?.()
  }

  hostWindow.addEventListener('pagehide', dispose, { once: true })
  if (lockedParentOrigin !== null) {
    post({ protocol: FRAME_PROTOCOL, type: 'ready' })
  }
  return dispose
}
