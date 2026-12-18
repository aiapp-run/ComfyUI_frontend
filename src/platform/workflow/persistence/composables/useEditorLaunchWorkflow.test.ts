import { beforeEach, describe, expect, it, vi } from 'vitest'

const {
  fetchApiMock,
  isApiJsonMock,
  loadApiJsonMock,
  loadGraphDataMock,
  reportErrorMock
} = vi.hoisted(() => ({
  fetchApiMock: vi.fn(),
  isApiJsonMock: vi.fn(),
  loadApiJsonMock: vi.fn(),
  loadGraphDataMock: vi.fn(),
  reportErrorMock: vi.fn()
}))

vi.mock(import('@/scripts/api'), () => ({
  api: {
    fetchApi: fetchApiMock
  } as never
}))

vi.mock(import('@/scripts/appInstance'), () => ({
  useApp: () =>
    ({
      isApiJson: isApiJsonMock,
      loadApiJson: loadApiJsonMock,
      loadGraphData: loadGraphDataMock
    }) as never
}))

vi.mock(import('@comfyorg/telemetry/reportError'), () => ({
  reportError: reportErrorMock
}))

vi.mock(import('@comfyorg/graph-model/workflowSchema'), { spy: true })

vi.mock(import('@/platform/workflow/core/services/workflowService'), () => ({
  useWorkflowService: () =>
    ({
      openWorkflow: vi.fn()
    }) as never
}))

import { validateComfyWorkflow } from '@comfyorg/graph-model/workflowSchema'

import {
  readShareSlugFromSearch,
  useEditorLaunchWorkflow
} from './useEditorLaunchWorkflow'

describe('useEditorLaunchWorkflow ?share= support', () => {
  beforeEach(() => {
    window.name = ''
    window.history.replaceState(null, '', '/')
  })

  it('validates share slugs from search strings', () => {
    expect(readShareSlugFromSearch('?share=shr_abcdefghijklmnopqrstuvwx')).toBe(
      'shr_abcdefghijklmnopqrstuvwx'
    )
    expect(readShareSlugFromSearch('')).toBeNull()
    expect(readShareSlugFromSearch('?share=short')).toBeNull()
    expect(readShareSlugFromSearch('?share=../etc/passwd')).toBeNull()
    expect(readShareSlugFromSearch(`?share=${'a'.repeat(65)}`)).toBeNull()
  })

  it('loads a published workflow from ?share= and strips the query param on success', async () => {
    window.history.replaceState(
      null,
      '',
      '/?panel=comfyui&share=shr_demo1234567890'
    )
    const workflowJson = { nodes: [{ id: 1, type: 'CheckpointLoaderSimple' }] }
    isApiJsonMock.mockReturnValue(false)
    vi.mocked(validateComfyWorkflow).mockResolvedValue(workflowJson as never)
    loadGraphDataMock.mockResolvedValue(undefined)
    fetchApiMock.mockResolvedValue(
      new Response(
        JSON.stringify({
          share_id: 'shr_demo1234567890',
          name: 'Demo Shared Workflow',
          workflow_json: workflowJson
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      )
    )

    const { loadEditorLaunchWorkflow } = useEditorLaunchWorkflow()
    await expect(loadEditorLaunchWorkflow()).resolves.toBe('loaded')

    expect(fetchApiMock).toHaveBeenCalledWith(
      '/workflows/published/shr_demo1234567890',
      { cache: 'no-store' }
    )
    expect(loadGraphDataMock).toHaveBeenCalledWith(
      workflowJson,
      true,
      true,
      'Demo Shared Workflow'
    )
    expect(window.location.search).toBe('?panel=comfyui')
  })

  it('returns failed and consumes body on 404 without stripping share param', async () => {
    window.history.replaceState(null, '', '/?share=shr_missing12345678')
    const cancelSpy = vi.fn().mockResolvedValue(undefined)
    fetchApiMock.mockResolvedValue({
      ok: false,
      status: 404,
      body: { cancel: cancelSpy }
    })

    const { loadEditorLaunchWorkflow } = useEditorLaunchWorkflow()
    await expect(loadEditorLaunchWorkflow()).resolves.toBe('failed')

    expect(cancelSpy).toHaveBeenCalledTimes(1)
    expect(reportErrorMock).toHaveBeenCalledTimes(1)
    expect(window.location.search).toBe('?share=shr_missing12345678')
  })
})
