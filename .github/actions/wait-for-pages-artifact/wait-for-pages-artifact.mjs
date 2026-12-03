import { setTimeout as sleep } from 'node:timers/promises'

const MAX_WAIT_MS = 60_000
const REQUEST_TIMEOUT_MS = 5_000
const LIST_ARTIFACTS = '/twirp/github.actions.results.api.v1.ArtifactService/ListArtifacts'

// deploy-pages uses the Actions Results service, where a finalized upload can be
// temporarily missing. Poll the same listing without broadening token permissions.
// https://github.com/actions/deploy-pages/issues/451
function getResultsScope(runtimeToken) {
  let claims
  try {
    claims = JSON.parse(Buffer.from(runtimeToken.split('.')[1], 'base64url'))
  } catch {
    throw new Error('The Actions runtime token has an unreadable payload.')
  }
  const scope = typeof claims?.scp === 'string' &&
    claims.scp.split(/\s+/).find(value => value.startsWith('Actions.Results:'))
  const scopeParts = scope ? scope.split(':') : []
  const [, workflowRunBackendId, workflowJobRunBackendId] = scopeParts
  if (scopeParts.length !== 3 || !workflowRunBackendId || !workflowJobRunBackendId) {
    throw new Error('The Actions runtime token has no usable Results scope.')
  }
  return { workflowRunBackendId, workflowJobRunBackendId }
}

export function createArtifactLister(runtimeToken, resultsUrl, fetchResults = fetch) {
  if (!runtimeToken || !resultsUrl) {
    throw new Error('The Actions runner did not supply its Results URL and runtime token.')
  }
  const endpoint = new URL(LIST_ARTIFACTS, resultsUrl)
  if (endpoint.protocol !== 'https:') {
    throw new Error('The Actions Results URL must use HTTPS.')
  }
  const body = JSON.stringify(getResultsScope(runtimeToken))

  return async function listArtifacts(signal) {
    try {
      const response = await fetchResults(endpoint, {
        method: 'POST',
        headers: { Authorization: `Bearer ${runtimeToken}`, 'Content-Type': 'application/json' },
        body,
        redirect: 'error',
        signal,
      })
      if (response.status === 408 || response.status === 429 || response.status >= 500) {
        await response.body?.cancel()
        return { pending: `Actions Results HTTP ${response.status}` }
      }
      if (!response.ok) {
        await response.body?.cancel()
        throw new Error(`Actions Results returned HTTP ${response.status}.`)
      }
      const listing = await response.json()
      // Protobuf JSON may omit an empty repeated field.
      if (listing && !Array.isArray(listing) && typeof listing === 'object' &&
          (listing.artifacts === undefined || Array.isArray(listing.artifacts))) {
        return { artifacts: listing.artifacts ?? [] }
      }
      throw new Error('Actions Results returned an invalid artifact listing.')
    } catch (error) {
      if (error instanceof TypeError || signal.aborted) {
        return { pending: signal.aborted ? 'Actions Results request timed out' : 'Actions Results connection failed' }
      }
      if (error instanceof SyntaxError) {
        throw new Error('Actions Results returned invalid JSON.')
      }
      throw error
    }
  }
}

export async function waitForArtifact({ artifactId, artifactName, listArtifacts,
  now = () => performance.now(), wait = sleep, log = console.log }) {
  if (!/^[1-9]\d*$/.test(artifactId) || !artifactName) {
    throw new Error('The Pages artifact name or uploaded ID is missing or invalid.')
  }
  const deadline = now() + MAX_WAIT_MS
  let delay = 1_000
  let attempts = 0
  let pending
  while (now() < deadline) {
    attempts++
    const signal = AbortSignal.timeout(Math.max(1, Math.min(REQUEST_TIMEOUT_MS, Math.ceil(deadline - now()))))
    const { artifacts, pending: lookupFailure } = await listArtifacts(signal)
    const named = artifacts?.filter(artifact => artifact?.name === artifactName) ?? []
    if (named.length > 1) {
      throw new Error(`Actions Results listed ${named.length} artifacts named ${artifactName}.`)
    }
    if (named.length === 1 && String(named[0].databaseId ?? named[0].database_id) === artifactId) {
      log(`Pages artifact ${artifactId} became visible after ${attempts} lookup(s).`)
      return
    }
    pending = lookupFailure ?? (named.length ? 'only a different artifact ID was listed' : 'the artifact was not listed')
    if (attempts === 1) log(`Waiting for Pages artifact ${artifactId} (${pending}).`)
    const remaining = deadline - now()
    if (remaining > 0) await wait(Math.min(delay, remaining))
    delay = Math.min(delay * 2, 4_000)
  }
  throw new Error(`Pages artifact ${artifactId} was not visible after ${attempts} lookup(s) within 60 seconds: ${pending}.`)
}

if (import.meta.main) {
  try {
    await waitForArtifact({
      artifactId: process.env['INPUT_ARTIFACT-ID'],
      artifactName: process.env['INPUT_ARTIFACT-NAME'],
      listArtifacts: createArtifactLister(process.env.ACTIONS_RUNTIME_TOKEN, process.env.ACTIONS_RESULTS_URL),
    })
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}
