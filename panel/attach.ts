// The + menu dialog: pick files or folders, upload them, and leave a chip on
// the composer that tells the agent where they are. Clicking the chip brings
// this dialog back with the batch it carries.
import {
  connectHost,
  HostRequestError,
  isGuestAttachItem,
  type AttachIssueRequest,
  type JsonValue,
} from '@openchamber/sdk'
import {
  applyHostReady,
  mountButton,
  mountEmpty,
  mountList,
  mountText,
} from '@openchamber/sdk/ui'

import { humanSize, mountUploader, type UploadResult } from './uploader.ts'

const host = connectHost()
const root = document.querySelector<HTMLElement>('#root')
if (!root) throw new Error('no root')

const TEXT_MAX = 15_800
// The chip stores at most this many paths for the card; the text it shows the
// agent is cut by characters instead. Both are named where the card says what
// it left out.
const CARD_MAX = 40

const chipText = (result: UploadResult): string => {
  const where =
    result.dest && result.dest !== '.' ? result.dest : 'the project root'
  const head = `${result.files.length} ${result.files.length === 1 ? 'file' : 'files'} in ${where}:`
  const lines: string[] = []
  for (const file of result.files) {
    const next = `- ${file.absolute ?? file.path}`
    if (head.length + lines.join('\n').length + next.length > TEXT_MAX - 120) {
      lines.push(`- … ${result.files.length - lines.length} more`)
      break
    }
    lines.push(next)
  }
  return `${head}\n${lines.join('\n')}`
}

const attachBatch = async (result: UploadResult): Promise<void> => {
  const first = result.files[0]
  const where = result.dest && result.dest !== '.' ? result.dest : null
  const title =
    result.files.length === 1 && first
      ? first.path
      : `${result.files.length} files${where ? ` in ${where}` : ''}`

  try {
    await host.attach({
      providerId: 'upload',
      id: `upload-${Date.now()}`,
      title: title.slice(0, 200),
      url: first?.absolute
        ? `file://${first.absolute}`
        : (first?.path ?? 'uploads'),
      text: chipText(result),
      data: {
        dest: result.dest,
        // The true count rides along with the slice, so the card can say how
        // many paths it is not showing instead of reading as a 40-file batch.
        count: result.files.length,
        files: result.files
          .slice(0, CARD_MAX)
          .map((file) => ({ path: file.path.slice(0, 200), size: file.size })),
      },
    })
    // A limit the service worked around would otherwise be lost: this dialog
    // closes the moment the chip lands. `toast` has no warning kind, and this
    // is not an error — the upload landed.
    if (result.notes && result.notes.length > 0) {
      await host.toast({
        kind: 'info',
        message: result.notes.join(' '),
        persistent: false,
      })
    }
    await host.close()
  } catch (error) {
    const reason =
      error instanceof HostRequestError
        ? `${error.code}: ${error.message}`
        : String(error)
    await host.toast({
      kind: 'error',
      message: `Could not attach the upload. ${reason}`,
      persistent: false,
    })
  }
}

// `data` is what this extension put on the chip; the host stores it and hands
// it back untouched. Anything else is not ours to read.
const readBatch = (
  data: JsonValue | undefined,
): {
  dest: string
  count: number
  files: { path: string; size: number }[]
} | null => {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null
  const raw = (data as Record<string, unknown>).files
  if (!Array.isArray(raw)) return null
  const files = raw
    .filter(
      (entry): entry is Record<string, unknown> =>
        Boolean(entry) && typeof entry === 'object' && !Array.isArray(entry),
    )
    .map((entry) => ({
      path: String(entry.path ?? ''),
      size: Number(entry.size ?? 0),
    }))
    .filter((entry) => entry.path !== '')
  if (files.length === 0) return null
  const dest =
    typeof (data as Record<string, unknown>).dest === 'string'
      ? String((data as Record<string, unknown>).dest)
      : '.'
  const stored = Number((data as Record<string, unknown>).count)
  // Cards written before the count travelled keep reading: the slice is all
  // they ever had, so it is also the total.
  const count =
    Number.isFinite(stored) && stored >= files.length ? stored : files.length
  return { dest, count, files }
}

const renderBatch = (item: AttachIssueRequest): void => {
  const batch = readBatch(item.data)
  if (!batch) return
  mode = 'batch'
  root.replaceChildren()
  const page = document.createElement('div')
  page.className = 'page'
  root.append(page)

  const where = batch.dest === '.' ? 'the project root' : batch.dest
  const hidden = batch.count - batch.files.length
  mountText(page, {
    // A batch bigger than the card carries says both numbers and the reason,
    // so the missing paths do not look like a failed upload.
    text:
      hidden > 0
        ? `${batch.count.toLocaleString('en-US')} files in ${where}. This card lists the first ${batch.files.length}; the chip's text stops at ${TEXT_MAX.toLocaleString('en-US')} characters.`
        : `${batch.count} ${batch.count === 1 ? 'file' : 'files'} in ${where}.`,
  })
  mountList(page, {
    items: batch.files.map((file, index) => ({
      id: `${index}`,
      title: file.path,
      meta: humanSize(file.size),
    })),
    ariaLabel: 'Files in this upload',
    onSelect: (id) => {
      const file = batch.files[Number(id)]
      if (!file) return
      void host
        .writeClipboard(file.path)
        .then(() =>
          host.toast({
            kind: 'success',
            message: 'Path copied.',
            persistent: false,
          }),
        )
        .catch(() =>
          host.toast({
            kind: 'error',
            message: 'Could not copy the path.',
            persistent: false,
          }),
        )
    },
  })
  const actions = document.createElement('div')
  actions.className = 'actions'
  page.append(actions)
  mountButton(actions, {
    label: 'Close',
    variant: 'ghost',
    onClick: () => void host.close(),
  })
}

let mode: 'idle' | 'batch' | 'empty' | 'upload' = 'idle'
let mountedDirectory: string | null = null

const showEmpty = (): void => {
  if (mode === 'batch' || mode === 'empty') return
  mode = 'empty'
  root.replaceChildren()
  mountEmpty(root, {
    title: 'Open a project first',
    body: 'Uploads need an open project so relative destinations know where to point. Pick a project in the sidebar and open this again.',
  })
}

host.onItem((item) => {
  if (isGuestAttachItem(item)) renderBatch(item)
})

host.onReady((context) => {
  applyHostReady(context, document.documentElement)
  if (mode === 'batch') return
  if (!context.directory) {
    showEmpty()
    return
  }
  if (context.directory === mountedDirectory) return
  mountedDirectory = context.directory
  mode = 'upload'
  root.replaceChildren()
  const page = document.createElement('div')
  page.className = 'page'
  root.append(page)
  mountUploader({
    host,
    root: page,
    directory: context.directory,
    onUploaded: (result) => attachBatch(result),
  })
})
