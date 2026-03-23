declare const process: {
  argv: string[]
  env: Record<string, string | undefined>
  exitCode?: number
}

const API_URL = process.env.API_URL ?? 'https://backend.mainnet.alephium.org/blocks'
const FETCH_INTERVAL_MS = parsePositiveInt(process.env.FETCH_INTERVAL_MS, 5_000)
const RENDER_INTERVAL_MS = parsePositiveInt(process.env.RENDER_INTERVAL_MS, 1_000)
const REQUEST_TIMEOUT_MS = parsePositiveInt(process.env.REQUEST_TIMEOUT_MS, 10_000)
const RUN_ONCE = process.argv.includes('--once')

const GROUP_COUNT = 4
const CHAIN_SLOT_COUNT = GROUP_COUNT * GROUP_COUNT

interface Block {
  hash: string
  timestamp: number
  chainFrom: number
  chainTo: number
  height: number
  txNumber: number
  mainChain: boolean
  hashRate: string
}

interface BlocksResponse {
  total: number
  blocks: Block[]
}

interface CachedBlock extends Block {
  slot: number
}

const latestBlocks = new Map<number, CachedBlock>()

let lastFetchAt: number | null = null
let lastSuccessAt: number | null = null
let lastFetchedCount = 0
let lastUpdatedCount = 0
let lastError: string | null = null

function parsePositiveInt(rawValue: string | undefined, fallback: number): number {
  const value = Number(rawValue)
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : fallback
}

function toSlot(chainFrom: number, chainTo: number): number {
  return chainFrom * GROUP_COUNT + chainTo
}

function formatAge(ms: number): string {
  const totalSeconds = Math.max(0, ms / 1000)

  if (totalSeconds < 60) {
    return `${totalSeconds.toFixed(1)}s`
  }

  const totalMinutes = Math.floor(totalSeconds / 60)
  const seconds = totalSeconds % 60

  if (totalMinutes < 60) {
    return `${totalMinutes}m ${seconds.toFixed(1)}s`
  }

  const hours = Math.floor(totalMinutes / 60)
  const minutes = totalMinutes % 60
  return `${hours}h ${minutes}m ${seconds.toFixed(0)}s`
}

function formatTimestamp(timestamp: number | null): string {
  return timestamp === null ? 'n/a' : new Date(timestamp).toISOString()
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms)
  })
}

async function fetchBlocks(): Promise<Block[]> {
  const response = await fetch(API_URL, {
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
  })

  if (!response.ok) {
    throw new Error(`Request failed: ${response.status} ${response.statusText}`)
  }

  const payload = (await response.json()) as Partial<BlocksResponse>

  if (!Array.isArray(payload.blocks)) {
    throw new Error('Response is missing a blocks array')
  }

  return payload.blocks
}

function isNewerBlock(nextBlock: Block, currentBlock: CachedBlock | undefined): boolean {
  if (!currentBlock) {
    return true
  }

  if (nextBlock.timestamp !== currentBlock.timestamp) {
    return nextBlock.timestamp > currentBlock.timestamp
  }

  return nextBlock.height > currentBlock.height
}

function updateLatestBlocks(blocks: Block[]): number {
  let updatedChains = 0

  for (const block of blocks) {
    if (!block.mainChain) {
      continue
    }

    const slot = toSlot(block.chainFrom, block.chainTo)
    const currentBlock = latestBlocks.get(slot)

    if (!isNewerBlock(block, currentBlock)) {
      continue
    }

    latestBlocks.set(slot, { ...block, slot })
    updatedChains += 1
  }

  return updatedChains
}

function renderSnapshot(): void {
  const now = Date.now()
  const rows = []

  for (let chainFrom = 0; chainFrom < GROUP_COUNT; chainFrom += 1) {
    for (let chainTo = 0; chainTo < GROUP_COUNT; chainTo += 1) {
      const slot = toSlot(chainFrom, chainTo)
      const block = latestBlocks.get(slot)

      rows.push({
        slot,
        chain: `${chainFrom}->${chainTo}`,
        height: block?.height ?? 'waiting',
        age: block ? formatAge(now - block.timestamp) : 'n/a',
        blockTime: block ? formatTimestamp(block.timestamp) : 'n/a',
        hash: block ? `${block.hash.slice(0, 12)}...` : 'n/a'
      })
    }
  }

  console.clear()
  console.log('Alephium block age monitor')
  console.log(`API: ${API_URL}`)
  console.log(`Now: ${formatTimestamp(now)}`)
  console.log(`Last fetch attempt: ${formatTimestamp(lastFetchAt)}`)
  console.log(`Last successful fetch: ${formatTimestamp(lastSuccessAt)}`)
  console.log(`Cached chains: ${latestBlocks.size}/${CHAIN_SLOT_COUNT}`)
  console.log(`Last fetch result: fetched ${lastFetchedCount} blocks, updated ${lastUpdatedCount} chains`)

  if (lastError) {
    console.log(`Last error: ${lastError}`)
  }

  console.table(rows)
}

async function pollOnce(): Promise<void> {
  lastFetchAt = Date.now()

  try {
    const blocks = await fetchBlocks()
    lastFetchedCount = blocks.length
    lastUpdatedCount = updateLatestBlocks(blocks)
    lastSuccessAt = Date.now()
    lastError = null
  } catch (error) {
    lastFetchedCount = 0
    lastUpdatedCount = 0
    lastError = error instanceof Error ? error.message : String(error)
  }
}

async function main(): Promise<void> {
  renderSnapshot()

  if (RUN_ONCE) {
    await pollOnce()
    renderSnapshot()
    return
  }

  setInterval(() => {
    renderSnapshot()
  }, RENDER_INTERVAL_MS)

  await pollOnce()
  renderSnapshot()

  while (true) {
    await sleep(FETCH_INTERVAL_MS)
    await pollOnce()
    renderSnapshot()
  }
}

main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
