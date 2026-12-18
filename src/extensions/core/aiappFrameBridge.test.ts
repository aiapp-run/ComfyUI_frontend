import { describe, expect, it, vi } from 'vitest'

import {
  FRAME_PROTOCOL,
  installAiappFrameBridge,
  parseHostToFrameMessage,
  resolveParentOrigin
} from './aiappFrameBridge'

describe('aiappFrameBridge', () => {
  it('resolves only valid http/https parent origins from referrer', () => {
    expect(resolveParentOrigin('https://domon.ai/workspace?foo=1')).toBe(
      'https://domon.ai'
    )
    expect(resolveParentOrigin('http://127.0.0.1:19750/')).toBe(
      'http://127.0.0.1:19750'
    )
    expect(resolveParentOrigin('javascript:alert(1)')).toBeNull()
    expect(resolveParentOrigin('')).toBeNull()
  })

  it('rejects polluted or malformed host messages', () => {
    const polluted = JSON.parse(
      '{"protocol":"comfy-frame/1","type":"ping","nonce":"n1","__proto__":{"x":1}}'
    )
    expect(parseHostToFrameMessage(polluted)).toBeNull()
    expect(
      parseHostToFrameMessage({
        protocol: 'other/1',
        type: 'ping',
        nonce: 'n1'
      })
    ).toBeNull()
    expect(
      parseHostToFrameMessage({
        protocol: FRAME_PROTOCOL,
        type: 'openWorkflow',
        requestId: '../bad',
        source: { kind: 'published', slug: 'ok' }
      })
    ).toBeNull()
  })

  it('emits ready, answers ping/pong, syncs theme/locale, and opens workflows', async () => {
    const listeners = new Map<string, Set<EventListener>>()
    const posted: unknown[] = []
    const parentWindow = {
      postMessage: (msg: unknown) => {
        posted.push(msg)
      }
    }
    const setTheme = vi.fn()
    const setLocale = vi.fn()
    const loadGraph = vi.fn(async () => true)
    const fetchApi = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            workflow: { nodes: [{ id: 1, type: 'Note' }], links: [] },
            label: 'Test Flow'
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        )
    )

    const dispose = installAiappFrameBridge({
      parentWindow,
      referrer: 'http://127.0.0.1:19750/',
      eventTarget: {
        addEventListener: (
          type: string,
          fn: EventListenerOrEventListenerObject
        ) => {
          if (typeof fn !== 'function') return
          const set = listeners.get(type) ?? new Set()
          set.add(fn)
          listeners.set(type, set)
        },
        removeEventListener: (
          type: string,
          fn: EventListenerOrEventListenerObject
        ) => {
          if (typeof fn !== 'function') return
          listeners.get(type)?.delete(fn)
        }
      },
      setTheme,
      setLocale,
      fetchApi,
      loadGraph
    })

    expect(posted[0]).toEqual({ protocol: FRAME_PROTOCOL, type: 'ready' })

    const emitMessage = (
      origin: string,
      data: unknown,
      source = parentWindow
    ) => {
      const event = new MessageEvent('message', { origin, data })
      Object.defineProperty(event, 'source', { value: source })
      for (const fn of listeners.get('message') ?? []) fn(event)
    }

    // Wrong origin is ignored
    emitMessage('https://evil.example', {
      protocol: FRAME_PROTOCOL,
      type: 'ping',
      nonce: 'x'
    })
    expect(posted).toHaveLength(1)

    // Valid ping -> pong
    emitMessage('http://127.0.0.1:19750', {
      protocol: FRAME_PROTOCOL,
      type: 'ping',
      nonce: 'n-1'
    })
    expect(posted[1]).toEqual({
      protocol: FRAME_PROTOCOL,
      type: 'pong',
      nonce: 'n-1'
    })

    // Sync theme & locale
    emitMessage('http://127.0.0.1:19750', {
      protocol: FRAME_PROTOCOL,
      type: 'sync-theme',
      theme: 'light'
    })
    emitMessage('http://127.0.0.1:19750', {
      protocol: FRAME_PROTOCOL,
      type: 'sync-locale',
      locale: 'zh'
    })
    expect(setTheme).toHaveBeenCalledWith('light')
    expect(setLocale).toHaveBeenCalledWith('zh')

    // openWorkflow
    emitMessage('http://127.0.0.1:19750', {
      protocol: FRAME_PROTOCOL,
      type: 'openWorkflow',
      requestId: 'req-1',
      source: { kind: 'published', slug: 'demo-flow' }
    })
    await vi.waitFor(() => {
      expect(posted).toContainEqual({
        protocol: FRAME_PROTOCOL,
        type: 'workflowOpened',
        requestId: 'req-1'
      })
    })
    expect(fetchApi).toHaveBeenCalledWith('/workflows/published/demo-flow', {
      cache: 'no-store'
    })

    // Unauthorized event emits status error
    for (const fn of listeners.get('aiapp:unauthorized') ?? []) {
      fn(new CustomEvent('aiapp:unauthorized'))
    }
    expect(posted).toContainEqual({
      protocol: FRAME_PROTOCOL,
      type: 'status',
      phase: 'error',
      detail: 'unauthorized'
    })

    dispose()
  })

  it('resolves parent origin via ancestorOrigins when referrer is empty (no-referrer)', () => {
    const posted: Array<{ msg: unknown; origin: string }> = []
    const dispose = installAiappFrameBridge({
      parentWindow: {
        postMessage: (msg, origin) => {
          posted.push({ msg, origin })
        }
      },
      referrer: '',
      ancestorOrigins: ['http://127.0.0.1:19803'],
      eventTarget: {
        addEventListener: () => undefined,
        removeEventListener: () => undefined
      }
    })
    expect(posted).toEqual([
      {
        msg: { protocol: FRAME_PROTOCOL, type: 'ready' },
        origin: 'http://127.0.0.1:19803'
      }
    ])
    dispose()
  })

  it('stays silent when both referrer and ancestorOrigins are empty until first valid parent message, then locks origin', () => {
    const listeners = new Map<string, Set<EventListener>>()
    const posted: Array<{ msg: unknown; origin: string }> = []
    const parentWindow = {
      postMessage: (msg: unknown, origin: string) => {
        posted.push({ msg, origin })
      }
    }
    const dispose = installAiappFrameBridge({
      parentWindow,
      referrer: '',
      ancestorOrigins: [],
      eventTarget: {
        addEventListener: (
          type: string,
          fn: EventListenerOrEventListenerObject
        ) => {
          if (typeof fn !== 'function') return
          const set = listeners.get(type) ?? new Set()
          set.add(fn)
          listeners.set(type, set)
        },
        removeEventListener: (
          type: string,
          fn: EventListenerOrEventListenerObject
        ) => {
          if (typeof fn !== 'function') return
          listeners.get(type)?.delete(fn)
        }
      }
    })
    expect(posted).toHaveLength(0)

    const emit = (origin: string, data: unknown) => {
      const event = new MessageEvent('message', { origin, data })
      Object.defineProperty(event, 'source', { value: parentWindow })
      for (const fn of listeners.get('message') ?? []) fn(event)
    }

    // Invalid protocol does not lock origin
    emit('http://127.0.0.1:19803', {
      protocol: 'other/1',
      type: 'ping',
      nonce: 'x'
    })
    expect(posted).toHaveLength(0)

    // First valid message locks origin, emits ready, and answers pong
    emit('http://127.0.0.1:19803', {
      protocol: FRAME_PROTOCOL,
      type: 'ping',
      nonce: 'n1'
    })
    expect(posted).toEqual([
      {
        msg: { protocol: FRAME_PROTOCOL, type: 'ready' },
        origin: 'http://127.0.0.1:19803'
      },
      {
        msg: { protocol: FRAME_PROTOCOL, type: 'pong', nonce: 'n1' },
        origin: 'http://127.0.0.1:19803'
      }
    ])

    // Subsequent message from different origin is dropped
    emit('https://evil.example', {
      protocol: FRAME_PROTOCOL,
      type: 'ping',
      nonce: 'n2'
    })
    expect(posted).toHaveLength(2)

    dispose()
  })

  it('extracts aiapp-comfyui workflow_json / name for published and history prompt[2] / not_found for tasks', async () => {
    const listeners = new Map<string, Set<EventListener>>()
    const posted: unknown[] = []
    const parentWindow = {
      postMessage: (msg: unknown) => {
        posted.push(msg)
      }
    }
    const loadGraph = vi.fn(async () => true)
    const fetchApi = vi.fn(async (route: string) => {
      if (route === '/workflows/published/shr_abc') {
        return new Response(
          JSON.stringify({
            share_id: 'shr_abc',
            name: 'My Flow',
            workflow_json: { nodes: [{ id: 1, type: 'Note' }], links: [] }
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        )
      }
      if (route === '/history/task-1') {
        return new Response(
          JSON.stringify({
            'task-1': {
              prompt: [
                0,
                'task-1',
                { '1': { class_type: 'Note', inputs: {} } },
                {},
                []
              ]
            }
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        )
      }
      return new Response(JSON.stringify({}), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      })
    })

    const dispose = installAiappFrameBridge({
      parentWindow,
      referrer: 'http://127.0.0.1:19803/',
      eventTarget: {
        addEventListener: (
          type: string,
          fn: EventListenerOrEventListenerObject
        ) => {
          if (typeof fn !== 'function') return
          const set = listeners.get(type) ?? new Set()
          set.add(fn)
          listeners.set(type, set)
        },
        removeEventListener: (
          type: string,
          fn: EventListenerOrEventListenerObject
        ) => {
          if (typeof fn !== 'function') return
          listeners.get(type)?.delete(fn)
        }
      },
      fetchApi,
      loadGraph
    })

    const emitMessage = (data: unknown) => {
      const event = new MessageEvent('message', {
        origin: 'http://127.0.0.1:19803',
        data
      })
      Object.defineProperty(event, 'source', { value: parentWindow })
      for (const fn of listeners.get('message') ?? []) fn(event)
    }

    emitMessage({
      protocol: FRAME_PROTOCOL,
      type: 'openWorkflow',
      requestId: 'req-pub',
      source: { kind: 'published', slug: 'shr_abc' }
    })
    await vi.waitFor(() => {
      expect(posted).toContainEqual({
        protocol: FRAME_PROTOCOL,
        type: 'workflowOpened',
        requestId: 'req-pub'
      })
    })
    expect(loadGraph).toHaveBeenCalledWith(
      { nodes: [{ id: 1, type: 'Note' }], links: [] },
      'My Flow'
    )

    emitMessage({
      protocol: FRAME_PROTOCOL,
      type: 'openWorkflow',
      requestId: 'req-task-ok',
      source: { kind: 'task', taskId: 'task-1' }
    })
    await vi.waitFor(() => {
      expect(posted).toContainEqual({
        protocol: FRAME_PROTOCOL,
        type: 'workflowOpened',
        requestId: 'req-task-ok'
      })
    })

    emitMessage({
      protocol: FRAME_PROTOCOL,
      type: 'openWorkflow',
      requestId: 'req-task-missing',
      source: { kind: 'task', taskId: 'task-missing' }
    })
    await vi.waitFor(() => {
      expect(posted).toContainEqual({
        protocol: FRAME_PROTOCOL,
        type: 'workflowOpenFailed',
        requestId: 'req-task-missing',
        code: 'not_found'
      })
    })

    dispose()
  })
})
