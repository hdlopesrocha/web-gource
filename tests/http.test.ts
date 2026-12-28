import { afterEach, describe, expect, it, vi } from 'vitest'
import { requestJson } from '../src/git/http'
import { GitError } from '../src/git/errors'

const realFetch = globalThis.fetch

function truncatedJsonResponse(): Response {
  return new Response('[{\"sha\":\"abc\"', {
    status: 200,
    headers: { 'content-type': 'application/json' },
  })
}

function okJsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  })
}

afterEach(() => {
  globalThis.fetch = realFetch
  vi.restoreAllMocks()
})

describe('requestJson malformed-response recovery', () => {
  it('retries a truncated JSON body with cache reload and returns the next valid page', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(truncatedJsonResponse())
      .mockResolvedValueOnce(okJsonResponse([{ sha: 'abc' }]))
    vi.stubGlobal('fetch', fetchMock)

    const result = await requestJson<{ sha: string }[]>('https://api.github.com/repos/acme/widget/commits?page=23', {
      retryDelayMs: 1,
    })

    expect(result.data).toEqual([{ sha: 'abc' }])
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect((fetchMock.mock.calls[0]![1] as RequestInit).cache).toBe('default')
    expect((fetchMock.mock.calls[1]![1] as RequestInit).cache).toBe('reload')
  })

  it('fails with a malformed JSON error only after retries are exhausted', async () => {
    const fetchMock = vi.fn(async () => truncatedJsonResponse())
    vi.stubGlobal('fetch', fetchMock)

    await expect(
      requestJson('https://api.github.com/repos/acme/widget/commits?page=23', {
        retries: 2,
        retryDelayMs: 1,
      }),
    ).rejects.toMatchObject({
      kind: 'unknown',
      message: /Malformed JSON response/,
    })
    expect(fetchMock).toHaveBeenCalledTimes(3)
  })

  it('does not retry when the request is aborted while reading the body', async () => {
    const controller = new AbortController()
    const aborted = Object.assign(new Error('aborted'), { name: 'AbortError' })
    const response = {
      ok: true,
      status: 200,
      headers: new Headers(),
      json: async () => {
        controller.abort()
        throw aborted
      },
    } as unknown as Response
    const fetchMock = vi.fn(async () => response)
    vi.stubGlobal('fetch', fetchMock)

    const promise = requestJson('https://api.github.com/repos/acme/widget/commits', {
      retries: 3,
      retryDelayMs: 1,
      signal: controller.signal,
    })
    await expect(promise).rejects.toBeInstanceOf(GitError)
    await expect(promise).rejects.toMatchObject({ kind: 'aborted' })
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })
})
