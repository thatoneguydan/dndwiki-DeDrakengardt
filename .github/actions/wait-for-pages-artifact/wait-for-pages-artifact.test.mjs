import assert from 'node:assert/strict'
import test from 'node:test'
import { createArtifactLister, waitForArtifact } from './wait-for-pages-artifact.mjs'

const artifactName = 'github-pages-2'
const artifactId = '15729001786'
const uploaded = { name: artifactName, databaseId: artifactId }
const runtimeToken = `header.${Buffer.from(JSON.stringify({ scp: 'Other Actions.Results:run-id:job-id' })).toString('base64url')}.signature`
const resultsUrl = 'https://results.example.test/runner-context'

test('uses the same unfiltered run and job Results listing as deploy-pages', async () => {
  const listArtifacts = createArtifactLister(runtimeToken, resultsUrl, async (url, options) => {
    assert.equal(url.href, 'https://results.example.test/twirp/github.actions.results.api.v1.ArtifactService/ListArtifacts')
    assert.equal(options.method, 'POST')
    assert.equal(options.headers.Authorization, `Bearer ${runtimeToken}`)
    assert.equal(options.redirect, 'error')
    assert.deepEqual(JSON.parse(options.body), { workflowRunBackendId: 'run-id', workflowJobRunBackendId: 'job-id' })
    return Response.json({ artifacts: [uploaded] })
  })
  assert.deepEqual(await listArtifacts(AbortSignal.timeout(100)), { artifacts: [uploaded] })
})

test('handles missing entries and short-lived transport failures', async () => {
  const responses = [Response.json({}), new Response('', { status: 503 })]
  const listArtifacts = createArtifactLister(runtimeToken, resultsUrl, async () => responses.shift())
  assert.deepEqual(await listArtifacts(AbortSignal.timeout(100)), { artifacts: [] })
  assert.deepEqual(await listArtifacts(AbortSignal.timeout(100)), { pending: 'Actions Results HTTP 503' })
})

test('reports configuration, permission, and protocol errors without response bodies', async () => {
  assert.throws(() => createArtifactLister('invalid-token', resultsUrl), /unreadable payload/)
  const responses = [new Response('private response', { status: 403 }), Response.json({ artifacts: 'invalid' })]
  const listArtifacts = createArtifactLister(runtimeToken, resultsUrl, async () => responses.shift())
  await assert.rejects(listArtifacts(AbortSignal.timeout(100)), { message: 'Actions Results returned HTTP 403.' })
  await assert.rejects(listArtifacts(AbortSignal.timeout(100)), /invalid artifact listing/)
})

function poll(listArtifacts, { id = artifactId } = {}) {
  let elapsed = 0
  const delays = []
  const result = waitForArtifact({
    artifactId: id,
    artifactName,
    listArtifacts,
    log() {},
    now: () => elapsed,
    async wait(delay) {
      delays.push(delay)
      elapsed += delay
    },
  })
  return { result, delays }
}

test('proceeds immediately when the exact uploaded artifact is already visible', async () => {
  const { result, delays } = poll(async () => ({ artifacts: [uploaded] }))
  await result
  assert.deepEqual(delays, [])
})

test('retries an empty list and a mismatched artifact ID before accepting the upload', async () => {
  const results = [
    { artifacts: [{ ...uploaded, name: 'github-pages-1' }] },
    { artifacts: [{ ...uploaded, databaseId: '1' }] },
    { artifacts: [{ name: artifactName, database_id: Number(artifactId) }] },
  ]
  const { result, delays } = poll(async () => results.shift())
  await result
  assert.deepEqual(delays, [1_000, 2_000])
})

test('fails after one minute with the latest pending reason', async () => {
  const { result, delays } = poll(async () => ({ pending: 'Actions Results HTTP 503' }))
  await assert.rejects(result, /within 60 seconds: Actions Results HTTP 503/)
  assert.deepEqual(delays.slice(0, 4), [1_000, 2_000, 4_000, 4_000])
  assert.equal(delays.reduce((sum, delay) => sum + delay, 0), 60_000)
})

test('fails immediately on invalid upload input or duplicate names', async () => {
  const noId = poll(async () => assert.fail('invalid input must never poll'), { id: '' })
  await assert.rejects(noId.result, /missing or invalid/)
  const duplicate = poll(async () => ({ artifacts: [uploaded, { ...uploaded, databaseId: '1' }] }))
  await assert.rejects(duplicate.result, /2 artifacts named github-pages-2/)
  assert.deepEqual(duplicate.delays, [])
})
