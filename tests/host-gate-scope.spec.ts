import { describe, expect, it, vi } from 'vitest'
import { IncomingMessage, ServerResponse } from 'node:http'
import { Socket } from 'node:net'
import { apply, Config } from '../src/index.ts'

// Regression: the route called `ctx.get('connection').admit(req)` from the
// plugin's own context, which never injected `connection.authentication`.
// Cordis answers that property read inside `admit()` with
// `cannot get property "connection.authentication" without inject`; the fence
// caught it and reported host-check-failed. The route must call `admit` from
// the scope created with both services injected.

function mount() {
  let handler: (req: IncomingMessage, res: ServerResponse) => Promise<void>
  const admit = vi.fn(() => ({ peer: { id: 'page' } }))
  const guardError = new Error('cannot get property "connection.authentication" without inject')
  const scopedCtx = { get: (name: string) => (name === 'connection' ? { admit } : undefined) }
  const injected: unknown[] = []
  const ctx = {
    effect: (setup: () => unknown) => setup(),
    on: () => () => {},
    get: (name: string) => (name === 'connection'
      ? { admit: () => { throw guardError } }
      : undefined),
    inject: (deps: unknown, callback: (scope: unknown) => unknown) => {
      injected.push(deps)
      callback(scopedCtx)
      return {}
    },
    settings: { get: () => ({ preference: 'en' }) },
    sessions: { list: () => [] },
    agents: { list: () => [] },
    webServer: {
      register: (route: { handler: typeof handler }) => {
        handler = route.handler
        return () => {}
      },
    },
    tools: { register: () => () => {} },
    commands: { register: () => () => {} },
  }
  apply(ctx, Config({ enableModelTool: false, maxDelayMs: 5_000, restartWakeMode: 'quiet' }))

  const noticeShown = async () => {
    let status = 0
    let body: Record<string, unknown> = {}
    const socket = new Socket()
    const request = new IncomingMessage(socket)
    request.method = 'POST'
    request.url = '/api/dsh-power-button/notice-shown'
    request.headers = {
      host: '127.0.0.1:3080',
      origin: 'http://127.0.0.1:3080',
      'sec-fetch-site': 'same-origin',
    }
    Object.defineProperty(socket, 'remoteAddress', { value: '127.0.0.1' })
    const response = new ServerResponse(request)
    vi.spyOn(response, 'writeHead').mockImplementation((code: number) => { status = code; return response })
    vi.spyOn(response, 'end').mockImplementation((text?: unknown) => {
      if (typeof text === 'string') body = JSON.parse(text) as Record<string, unknown>
      return response
    })
    vi.spyOn(response, 'once').mockReturnValue(response)
    try {
      await handler(request, response)
    } finally {
      socket.destroy()
    }
    return { status, body, request }
  }

  return { admit, injected, noticeShown }
}

describe('host admission gate scope', () => {
  it('calls admit from a scope that injected connection.authentication', async () => {
    const { admit, injected, noticeShown } = mount()
    // DSH 0.4 names the associated service `connection:authentication`; the
    // 0.3 line only knows the dotted spelling. Both scopes are declared, and
    // whichever the host resolves supplies the same guarded context.
    expect(injected).toEqual([
      ['connection', 'connection:authentication'],
      ['connection', 'connection.authentication'],
    ])

    const { status, request } = await noticeShown()
    expect(status).toBe(200)
    expect(admit).toHaveBeenCalledTimes(1)
    // The full carrier request is forwarded, not a bare `{ headers }`.
    expect(admit).toHaveBeenCalledWith(request)
    expect(request.method).toBe('POST')
  })
})
