import { describe, expect, it } from 'vitest'

import {
  appendEditorSession,
  editorSessionFromNavigation,
  isEditorSessionId
} from './editorSessionUrl'

describe('editorSessionUrl', () => {
  it('validates eds_ session identifiers', () => {
    expect(isEditorSessionId('eds_abc123_-XYZ')).toBe(true)
    expect(isEditorSessionId('eds_')).toBe(false)
    expect(isEditorSessionId('plain_client')).toBe(false)
    expect(isEditorSessionId(`eds_${'a'.repeat(125)}`)).toBe(false)
  })

  it('appends client_id only for valid eds_ sessions', () => {
    expect(appendEditorSession('/api/users', 'eds_session_1')).toBe(
      '/api/users?client_id=eds_session_1'
    )
    expect(
      appendEditorSession('/api/editor-launch?foo=bar#hash', 'eds_session_1')
    ).toBe('/api/editor-launch?foo=bar&client_id=eds_session_1#hash')
    expect(appendEditorSession('/api/users', 'regular-client')).toBe(
      '/api/users'
    )
  })

  it('extracts a single valid eds_ client_id from navigation search', () => {
    expect(editorSessionFromNavigation('?client_id=eds_valid_99')).toBe(
      'eds_valid_99'
    )
    expect(
      editorSessionFromNavigation('?client_id=eds_a&client_id=eds_b')
    ).toBeNull()
    expect(editorSessionFromNavigation('?client_id=invalid')).toBeNull()
    expect(editorSessionFromNavigation('')).toBeNull()
  })
})
