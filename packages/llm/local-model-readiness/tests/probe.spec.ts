import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import { expectedId, probeRoute } from '../src/probe.ts'

const servers: Server[] = []

afterEach(async () => {
  await Promise.all(servers.splice(0).map(server => new Promise<void>((resolve) => {
    server.closeAllConnections()
    server.close(() => { resolve() })
  })))
})

interface Seen { path: string | undefined; authorization: string | undefined }

/** Start a server on a free port; `reply` answers every request, `seen` records the last one. */
async function serve(reply: (response: ServerResponse) => void): Promise<{ endpoint: string; seen: Seen }> {
  const seen: Seen = { path: undefined, authorization: undefined }
  const server = createServer((request: IncomingMessage, response: ServerResponse) => {
    seen.path = request.url
    seen.authorization = request.headers.authorization
    reply(response)
  })
  servers.push(server)
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve) })
  const { port } = server.address() as AddressInfo
  return { endpoint: `http://127.0.0.1:${port}/v1/`, seen }
}

const json = (status: number, body: string) => (response: ServerResponse) => {
  response.writeHead(status, { 'content-type': 'application/json' })
  response.end(body)
}

const options = { timeoutMs: 2000 }

describe('expectedId', () => {
  it('is the served name when the route sets one, otherwise the model id', () => {
    expect(expectedId({ provider: 'p', model: 'm' })).toBe('m')
    expect(expectedId({ provider: 'p', model: 'm', served: 'Folder-M' })).toBe('Folder-M')
  })
})

describe('probeRoute', () => {
  it('is ready when a listed id equals the model', async () => {
    const { endpoint, seen } = await serve(json(200, '{"object":"list","data":[{"id":"a"},{"id":"b"}]}'))
    expect(await probeRoute(endpoint, { provider: 'p', model: 'b' }, options)).toEqual({ kind: 'ready' })
    expect(seen.path).toBe('/v1/models')
  })

  it('is ready when a listed id equals the served name instead of the model', async () => {
    const { endpoint } = await serve(json(200, '{"data":[{"id":"a"},{"id":"b"}]}'))
    expect(await probeRoute(endpoint, { provider: 'p', model: 'x', served: 'a' }, options)).toEqual({ kind: 'ready' })
  })

  it('asks the configured probe path and reads the id of a single-object reply', async () => {
    const { endpoint, seen } = await serve(json(200, '{"id":"Folder-X","object":"model"}'))
    expect(await probeRoute(endpoint, { provider: 'p', model: 'x', served: 'Folder-X', probe: 'model' }, options)).toEqual({ kind: 'ready' })
    expect(seen.path).toBe('/v1/model')
  })

  it('asks models for what is served when a custom probe path does not exist', async () => {
    const server = createServer((request: IncomingMessage, response: ServerResponse) => {
      if (request.url === '/v1/models') json(200, '{"data":[{"id":"other-model"}]}')(response)
      else json(404, '{"error":"unknown endpoint"}')(response)
    })
    servers.push(server)
    await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve) })
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`
    expect(await probeRoute(base, { provider: 'p', model: 'x', served: 'Folder-X', probe: 'model' }, options))
      .toEqual({ kind: 'mismatch', served: ['other-model'] })
  })

  it('is a mismatch carrying the served ids when none is expected', async () => {
    const { endpoint } = await serve(json(200, '{"data":[{"id":"a"}]}'))
    expect(await probeRoute(endpoint, { provider: 'p', model: 'z' }, options)).toEqual({ kind: 'mismatch', served: ['a'] })
  })

  it('non-JSON 200 is a mismatch with no served ids', async () => {
    const { endpoint } = await serve((response) => { response.writeHead(200, { 'content-type': 'text/html' }); response.end('<html>proxy</html>') })
    expect(await probeRoute(endpoint, { provider: 'p', model: 'z' }, options)).toEqual({ kind: 'mismatch', served: [] })
  })

  it('is loading while the server answers 503', async () => {
    const { endpoint } = await serve(json(503, '{"detail":"No models are currently loaded."}'))
    expect(await probeRoute(endpoint, { provider: 'p', model: 'z' }, options)).toEqual({ kind: 'loading' })
  })

  it('is refused with the status for any other failure status', async () => {
    const { endpoint } = await serve(json(401, '{}'))
    expect(await probeRoute(endpoint, { provider: 'p', model: 'z' }, options)).toEqual({ kind: 'refused', status: 401 })
  })

  it('is unreachable when nothing listens', async () => {
    const { endpoint } = await serve(json(200, '{}'))
    await new Promise<void>((resolve) => { servers.pop()?.close(() => { resolve() }) })
    expect(await probeRoute(endpoint, { provider: 'p', model: 'z' }, options)).toEqual({ kind: 'unreachable' })
  })

  it('a stalled server times out as unreachable', async () => {
    const { endpoint } = await serve(() => { /* never answers */ })
    expect(await probeRoute(endpoint, { provider: 'p', model: 'z' }, { timeoutMs: 100 })).toEqual({ kind: 'unreachable' })
  })

  it('sends the API key as a bearer credential', async () => {
    const { endpoint, seen } = await serve(json(200, '{"data":[]}'))
    await probeRoute(endpoint, { provider: 'p', model: 'z' }, { ...options, apiKey: 'k' })
    expect(seen.authorization).toBe('Bearer k')
  })

  it('reports the refused probe when neither the custom path nor models answers', async () => {
    const server = createServer((_request: IncomingMessage, response: ServerResponse) => { json(404, '{}')(response) })
    servers.push(server)
    await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve) })
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`
    expect(await probeRoute(base, { provider: 'p', model: 'x', probe: 'model' }, options)).toEqual({ kind: 'refused', status: 404 })
  })

  it('rejects with the caller abort reason instead of reporting unreachable', async () => {
    const { endpoint } = await serve(() => { /* never answers */ })
    const controller = new AbortController()
    const pending = probeRoute(endpoint, { provider: 'p', model: 'z' }, { timeoutMs: 5000, signal: controller.signal })
    controller.abort(new Error('model changed'))
    await expect(pending).rejects.toThrow('model changed')
  })

  it('reads only string ids from list entries and nothing from a JSON scalar', async () => {
    const { endpoint } = await serve(json(200, '{"data":[1,null,{"name":"x"},{"id":2},{"id":"a"}]}'))
    expect(await probeRoute(endpoint, { provider: 'p', model: 'z' }, options)).toEqual({ kind: 'mismatch', served: ['a'] })
    const scalar = await serve(json(200, 'null'))
    expect(await probeRoute(scalar.endpoint, { provider: 'p', model: 'z' }, options)).toEqual({ kind: 'mismatch', served: [] })
    const numeric = await serve(json(200, '{"id":5}'))
    expect(await probeRoute(numeric.endpoint, { provider: 'p', model: 'z' }, options)).toEqual({ kind: 'mismatch', served: [] })
  })
})
