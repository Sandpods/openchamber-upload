// Smoke test for the two pages, with the host and the kit stubbed.
// Run with: bun test
import { expect, mock, test } from 'bun:test'
import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { strToU8, zipSync } from 'fflate'
import { readFile } from 'node:fs/promises'

GlobalRegistrator.register({ url: 'http://localhost/' })

type Call = [string, unknown]
const calls: Call[] = []
const storageValues = new Map<string, unknown>()
let readyListener: ((context: unknown) => void) | null = null
let itemListener: ((item: unknown) => void) | null = null

const uploads = new Map<string, string[]>()
let startPayload: { files?: { path: string }[] } | null = null
let finishPayload: { extractZips?: boolean } | null = null
// Chunk answers held back on purpose: a cancel that lands while requests are
// still open is the case worth pinning down.
let held: ((value: { status: number; body: string }) => void)[] | null = null

// What the picker sees. `created` records the last folder the page asked for so
// a test can check the request, and `browseFails` reproduces a folder that
// cannot be read.
const picker = {
  browseFails: false,
  resolveError: null as string | null,
  created: '',
  folders: ['Alpha', 'nested'],
  files: [{ name: 'package.json', size: 120 }],
  // A folder bigger than the listing cap: the page has to say both numbers.
  truncated: false,
  totals: { folderTotal: 0, fileTotal: 0 },
}

const serviceRequest = async ({
  path,
  body,
}: {
  path: string
  body?: string
}) => {
  const parsed = body ? JSON.parse(body) : {}
  if (path === '/resolve') {
    if (picker.resolveError) {
      return {
        status: 400,
        body: JSON.stringify({ error: picker.resolveError }),
      }
    }
    const dest = typeof parsed.dest === 'string' ? parsed.dest : ''
    return {
      status: 200,
      body: JSON.stringify({
        absolute: dest.startsWith('~/')
          ? `/Users/test/${dest.slice(2)}`
          : `/tmp/ws/${dest}`,
        display: dest || '.',
        home: '/Users/test',
        suggested: null,
      }),
    }
  }
  if (path === '/browse') {
    if (picker.browseFails) {
      return {
        status: 400,
        body: JSON.stringify({ error: 'That folder cannot be read.' }),
      }
    }
    const dest = typeof parsed.dest === 'string' ? parsed.dest : ''
    if (dest.endsWith('/created')) {
      return {
        status: 200,
        body: JSON.stringify({
          absolute: '/tmp/ws/created',
          display: 'created',
          parent: '/tmp/ws',
          selectable: true,
          reason: null,
          home: '/Users/test',
          project: '/tmp/ws',
          folders: [],
          files: [],
          truncated: false,
        }),
      }
    }
    return {
      status: 200,
      body: JSON.stringify({
        absolute: '/tmp/ws',
        display: '.',
        parent: '/tmp',
        selectable: true,
        reason: null,
        home: '/Users/test',
        project: '/tmp/ws',
        folders: picker.folders,
        files: picker.files,
        ...(picker.truncated
          ? {
              folderTotal: picker.totals.folderTotal,
              fileTotal: picker.totals.fileTotal,
            }
          : {}),
        truncated: picker.truncated,
      }),
    }
  }
  if (path === '/mkdir') {
    picker.created = String(parsed.name ?? '')
    return {
      status: 200,
      body: JSON.stringify({
        absolute: '/tmp/ws/created',
        display: 'created',
        name: picker.created,
      }),
    }
  }
  if (path === '/start') {
    startPayload = parsed
    uploads.set(parsed.uploadId ?? 'u1', [])
    return {
      status: 200,
      body: JSON.stringify({ uploadId: 'u1', dest: 'uploads', count: 1 }),
    }
  }
  if (path === '/chunk') {
    // `held` keeps the chunks in flight so a test can cancel mid-upload.
    if (held !== null) {
      return new Promise((resolve) => held?.push(resolve))
    }
    uploads.get(parsed.uploadId)?.push(parsed.data)
    return { status: 200, body: JSON.stringify({ received: 3 }) }
  }
  if (path === '/cancel') {
    return { status: 200, body: JSON.stringify({ cancelled: true }) }
  }
  if (path === '/finish') {
    finishPayload = parsed
    return {
      status: 200,
      body: JSON.stringify({
        dest: 'uploads',
        files: [
          { path: 'uploads/a.txt', size: 3, absolute: '/tmp/ws/uploads/a.txt' },
        ],
      }),
    }
  }
  return { status: 404, body: JSON.stringify({ error: 'unknown route' }) }
}

const host = {
  onReady: (listener: (context: unknown) => void) => {
    readyListener = listener
    return () => {}
  },
  onItem: (listener: (item: unknown) => void) => {
    itemListener = listener
    return () => {}
  },
  attach: async (request: unknown) => {
    calls.push(['attach', request])
  },
  close: async () => {
    calls.push(['close', null])
  },
  toast: async (value: unknown) => {
    calls.push(['toast', value])
  },
  serviceRequest,
  storage: {
    get: async (key: string) => storageValues.get(key),
    set: async (key: string, value: unknown) => {
      storageValues.set(key, value)
    },
  },
  writeClipboard: async () => {},
}

test('both views keep hidden controls out of layout even when flex styles apply', async () => {
  for (const page of ['panel/index.html', 'panel/attach.html']) {
    const html = await readFile(new URL(`../${page}`, import.meta.url), 'utf8')
    const style = html.match(/<style>([\s\S]*?)<\/style>/)?.[1] ?? ''
    expect(style).toMatch(
      /:where\(\[hidden\]\)\s*\{\s*display:\s*none\s*!important;/,
    )
  }
})

const buttonStub = (root: HTMLElement, props: Record<string, unknown>) => {
  const button = document.createElement('button')
  button.textContent = String(props.label ?? '')
  button.onclick = props.onClick as () => void
  root.append(button)
  return {
    update: (next: Record<string, unknown>) => {
      if (typeof next.label === 'string') button.textContent = next.label
      if (typeof next.disabled === 'boolean') button.disabled = next.disabled
    },
    dispose: () => button.remove(),
  }
}

const fieldStub = (root: HTMLElement, props: Record<string, unknown>) => {
  let current = { ...props }
  const label = document.createElement('span')
  label.textContent = String(current.label ?? '')
  const input = document.createElement('input')
  input.value = String(current.value ?? '')
  const note = document.createElement('span')
  input.oninput = () => (current.onChange as (v: string) => void)?.(input.value)
  root.append(label, input, note)
  return {
    update: (next: Record<string, unknown>) => {
      current = { ...current, ...next }
      if (typeof next.value === 'string') input.value = next.value
      note.textContent = String(current.error ?? current.helper ?? '')
    },
    dispose: () => {
      label.remove()
      input.remove()
      note.remove()
    },
  }
}

mock.module('@openchamber/sdk', () => ({
  connectHost: () => host,
  HostRequestError: class HostRequestError extends Error {},
  isGuestAttachItem: () => false,
}))

mock.module('@openchamber/sdk/ui', () => ({
  applyHostReady: () => {},
  mountButton: buttonStub,
  mountTextField: fieldStub,
  mountProgress: (root: HTMLElement) => {
    const bar = document.createElement('div')
    bar.className = 'progress'
    root.append(bar)
    return { update: () => {}, dispose: () => bar.remove() }
  },
  mountBanner: (root: HTMLElement, props: Record<string, unknown>) => {
    const banner = document.createElement('div')
    banner.className = 'banner'
    // Title and body both: a limit message puts the numbers in the body.
    banner.textContent = [props.title, props.body]
      .filter(Boolean)
      .map(String)
      .join(' ')
    root.append(banner)
    return { update: () => {}, dispose: () => banner.remove() }
  },
  mountList: (root: HTMLElement) => {
    const list = document.createElement('div')
    list.className = 'list'
    root.append(list)
    return { update: () => {}, dispose: () => list.remove() }
  },
  mountEmpty: (root: HTMLElement, props: Record<string, unknown>) => {
    const box = document.createElement('div')
    box.className = 'empty'
    box.textContent = String(props.title ?? '')
    root.append(box)
  },
  mountSeparator: (root: HTMLElement, props: Record<string, unknown>) => {
    if (props?.label) {
      const line = document.createElement('div')
      line.textContent = String(props.label)
      root.append(line)
    }
    return { update: () => {}, dispose: () => {} }
  },
  mountText: (root: HTMLElement, props: Record<string, unknown>) => {
    const text = document.createElement('div')
    text.textContent = String(props.text ?? '')
    root.append(text)
  },
}))

const ready = {
  theme: { mode: 'dark', tokens: {} },
  surface: 'dialog',
  locale: 'en',
  directory: '/tmp/ws',
  session: null,
  connection: { connected: false, account: null },
  settings: {},
  item: null,
}

// Called through a function so resetting the listener to null between tests
// does not narrow it to `never` for the call that follows.
const fireReady = (context: unknown): void => {
  if (typeof readyListener === 'function') readyListener(context)
}

test('the dialog renders the drop zone and uploads a picked file', async () => {
  document.body.innerHTML = '<div id="root"></div>'
  await import('../panel/attach.ts')
  expect(readyListener).not.toBeNull()
  fireReady(ready)

  const root = document.querySelector('#root')
  expect(root?.textContent).toContain('Drop files or folders')
  expect(readyListener).not.toBeNull()
  expect(itemListener).not.toBeNull()

  const file = new File(['abc'], 'a.txt')
  const drop = new Event('drop', { bubbles: true, cancelable: true })
  Object.defineProperty(drop, 'dataTransfer', {
    value: { items: [], files: [file], types: ['Files'] },
  })
  root?.querySelector('.page')?.dispatchEvent(drop)

  await new Promise((resolve) => setTimeout(resolve, 20))

  const upload = Array.from(document.querySelectorAll('button')).find(
    (button) => (button.textContent ?? '').startsWith('Upload'),
  )
  expect(upload?.textContent).toContain('1 file')
  upload?.click()

  await new Promise((resolve) => setTimeout(resolve, 60))

  const attach = calls.find(([name]) => name === 'attach')
  expect(attach).toBeDefined()
  const request = attach?.[1] as Record<string, unknown>
  expect(String(request.text)).toContain('uploads/a.txt')
  expect(String(request.title)).toBe('uploads/a.txt')
  expect(calls.some(([name]) => name === 'close')).toBe(true)
})

const tick = (ms = 40): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms))

const fileWithPath = (name: string, body: string, relative: string): File => {
  const file = new File([body], name)
  Object.defineProperty(file, 'webkitRelativePath', { value: relative })
  return file
}

const dropOn = async (files: File[]): Promise<void> => {
  const drop = new Event('drop', { bubbles: true, cancelable: true })
  Object.defineProperty(drop, 'dataTransfer', {
    value: { items: [], files, types: ['Files'] },
  })
  document.querySelector('.page')?.dispatchEvent(drop)
  await tick(120)
}

const uploadButton = (): HTMLButtonElement | undefined =>
  Array.from(document.querySelectorAll('button')).find((button) =>
    (button.textContent ?? '').startsWith('Upload'),
  )

test('the rail page renders the drop zone, the tree, and unzips', async () => {
  document.body.innerHTML = '<div id="root"></div>'
  readyListener = null
  await import('../panel/panel.ts')
  fireReady({ ...ready, surface: 'panel' })
  await tick()

  const root = document.querySelector('#root')
  expect(root?.textContent).toContain('Drop files or folders')
  expect(root?.textContent).toContain('Save to')
  expect(root?.textContent).toContain('Recent uploads')
  expect(root?.textContent).toContain('/tmp/ws/uploads/a.txt')
  // Both caps the upload runs on are on the page, not only in the message that
  // fires once you have already crossed one.
  expect(root?.textContent).toContain('Up to 5,000 files')
  expect(root?.textContent).toContain('no size limit per file')

  const folderInput = document.querySelector<HTMLInputElement>(
    'input[webkitdirectory]',
  )
  expect(folderInput).not.toBeNull()
  Object.defineProperty(folderInput as HTMLInputElement, 'files', {
    configurable: true,
    value: [fileWithPath('note.md', '# hi', 'proj/note.md')],
  })
  folderInput?.dispatchEvent(new Event('change'))
  await tick()

  const names = (): string[] =>
    Array.from(document.querySelectorAll('.node-name')).map(
      (node) => node.textContent ?? '',
    )
  expect(names()).toContain('proj')
  expect(names()).toContain('note.md')

  const bytes = zipSync({ 'src/a.ts': strToU8('a'), 'src/b.ts': strToU8('b') })
  await dropOn([new File([bytes], 'src.zip')])

  expect(names()).toEqual(
    expect.arrayContaining(['proj', 'note.md', 'src.zip']),
  )
  expect(names()).not.toContain('a.ts')
  expect(uploadButton()?.textContent).toContain('2 files')

  const rowFor = (name: string): Element | undefined =>
    Array.from(document.querySelectorAll('.node')).find(
      (row) => row.querySelector('.node-name')?.textContent === name,
    )

  const toggle = (name: string, checked: boolean): void => {
    const check = rowFor(name)?.querySelector<HTMLInputElement>('.node-check')
    if (!check) return
    check.checked = checked
    check.dispatchEvent(new Event('change'))
  }

  toggle('proj', false)
  await tick()
  expect(uploadButton()?.textContent).toContain('1 file')
  expect(uploadButton()?.disabled).toBe(false)
  expect(document.querySelector('.selection-summary')?.textContent).toContain(
    '1 of 2 selected',
  )

  const selectAll = Array.from(document.querySelectorAll('button')).find(
    (button) => button.textContent === 'Select all',
  )
  selectAll?.click()
  await tick()
  expect(uploadButton()?.textContent).toContain('2 files')
  toggle('proj', false)
  await tick()
  expect(uploadButton()?.textContent).toContain('1 file')

  rowFor('proj')?.querySelector<HTMLButtonElement>('.node-remove')?.click()
  await tick()
  expect(names()).toEqual(['src.zip'])

  const extractToggle =
    document.querySelector<HTMLInputElement>('.zip-option input')
  expect(extractToggle?.checked).toBe(true)
  if (extractToggle) {
    extractToggle.checked = false
    extractToggle.dispatchEvent(new Event('change'))
  }
  await tick()

  uploadButton()?.click()
  await tick(200)
  expect(startPayload?.files?.map((entry) => entry.path)).toEqual(['src.zip'])
  expect(finishPayload?.extractZips).toBe(false)
  expect(
    calls.some(
      ([name, value]) =>
        name === 'toast' && JSON.stringify(value).includes('ZIPs kept intact'),
    ),
  ).toBe(true)
  expect(
    calls
      .filter(([name]) => name === 'toast')
      .every(
        ([, value]) => (value as { persistent?: boolean }).persistent === false,
      ),
  ).toBe(true)
  expect(document.querySelector<HTMLElement>('.tree')?.hidden).toBe(true)
  expect(document.querySelector('.recent')?.textContent).toContain(
    '/tmp/ws/uploads/a.txt',
  )
  expect(storageValues.get('recent-v1:/tmp/ws')).toEqual([
    { path: '/tmp/ws/uploads/a.txt', size: 3, uploadedAt: expect.any(Number) },
    { path: '/tmp/ws/uploads/a.txt', size: 3, uploadedAt: expect.any(Number) },
  ])
})

const buttonWith = (text: string): HTMLButtonElement | undefined =>
  Array.from(document.querySelectorAll('button')).find(
    (button) => (button.textContent ?? '').trim() === text,
  )

test('the picker shows destination folders, creates one, and hands it back', async () => {
  buttonWith('Browse folders')?.click()
  await tick(150)

  const panel = (): HTMLElement | null =>
    document.querySelector<HTMLElement>('.browse')
  expect(panel()?.hidden).toBe(false)
  expect(panel()?.textContent).toContain('Alpha')
  expect(panel()?.textContent).not.toContain('package.json')
  expect(panel()?.querySelector('.browse-folder-icon')).not.toBeNull()
  expect(
    panel()?.querySelector<HTMLButtonElement>('.browse-up')?.disabled,
  ).toBe(false)

  buttonWith('New folder')?.click()
  await tick()
  const name = document.querySelector<HTMLInputElement>('.browse-input')
  expect(name).not.toBeNull()
  if (name) name.value = 'fresh'
  document
    .querySelector<HTMLFormElement>('.browse-newfolder')
    ?.dispatchEvent(new Event('submit'))
  await tick(150)

  expect(picker.created).toBe('fresh')
  expect(document.querySelector('.browse-path')?.textContent).toBe('created')
  expect(panel()?.textContent).toContain('No folders here')

  buttonWith('Use this folder')?.click()
  await tick(150)
  expect(panel()?.hidden).toBe(true)
  expect(
    document.querySelector<HTMLInputElement>('.dest-field input')?.value,
  ).toBe('created')
})

test('a folder with more destinations than the picker lists says how many it left out', async () => {
  // Back to a folder the stub lists in full, then open the picker on it.
  const field = document.querySelector<HTMLInputElement>('.dest-field input')
  if (field) {
    field.value = 'uploads'
    field.dispatchEvent(new Event('input'))
  }
  await tick(350)

  picker.truncated = true
  picker.totals = { folderTotal: 431, fileTotal: 9 }
  buttonWith('Browse folders')?.click()
  await tick(150)

  const text = document.querySelector<HTMLElement>('.browse')?.textContent ?? ''
  expect(text).toContain('Showing 2 of 431 folders')
  expect(text).not.toContain('files')
  expect(text).toContain('type the path to reach the rest')

  picker.truncated = false
  // Closed again so the next test opens the picker with one click, as a user
  // would have to.
  buttonWith('Browse folders')?.click()
  await tick(150)
  expect(document.querySelector<HTMLElement>('.browse')?.hidden).toBe(true)
})

test('a folder that cannot be read leaves the picker open with the reason', async () => {
  picker.browseFails = true
  buttonWith('Browse folders')?.click()
  await tick(150)
  expect(document.querySelector<HTMLElement>('.browse')?.hidden).toBe(false)
  expect(document.querySelector<HTMLElement>('.browse')?.textContent).toContain(
    'That folder cannot be read.',
  )
  picker.browseFails = false
})

test('an unusable destination stops the upload before it starts', async () => {
  await dropOn([new File(['x'], 'x.txt')])
  expect(uploadButton()?.disabled).toBe(false)

  picker.resolveError = 'Pick a folder inside your home folder, not all of it.'
  const field = document.querySelector<HTMLInputElement>('.dest-field input')
  if (field) {
    field.value = '~'
    field.dispatchEvent(new Event('input'))
  }
  await tick(350)

  expect(document.querySelector('.dest-field')?.textContent).toContain(
    'not all of it',
  )
  expect(uploadButton()?.disabled).toBe(true)
  picker.resolveError = null
})

test('cancelling mid-upload says cancelled, not failed', async () => {
  const field = document.querySelector<HTMLInputElement>('.dest-field input')
  if (field) {
    field.value = 'uploads'
    field.dispatchEvent(new Event('input'))
  }
  await tick(350)

  await dropOn([new File(['abcdef'], 'cancel.txt')])
  // Whatever is already listed stays listed: cancelling keeps the list for a
  // one-click retry, so the label it comes back to is the one it left.
  const before = uploadButton()?.textContent ?? ''
  expect(before.startsWith('Upload ')).toBe(true)

  held = []
  uploadButton()?.click()
  await tick(80)

  const cancel = buttonWith('Cancel upload')
  expect(cancel).toBeDefined()
  expect(buttonWith('Uploading…')).toBeDefined()
  cancel?.click()
  await tick(40)

  // The service drops the job on /cancel, so the chunks already in flight come
  // back refused. That is the cancel working, and the page has to say so.
  for (const release of held)
    release({
      status: 400,
      body: JSON.stringify({ error: 'Unknown upload.' }),
    })
  held = null
  await tick(150)

  const banner = document.querySelector('.banner')?.textContent ?? ''
  expect(banner).toContain('Upload cancelled.')
  expect(
    calls.some(
      ([name, value]) =>
        name === 'toast' && JSON.stringify(value).includes('Upload cancelled.'),
    ),
  ).toBe(true)
  expect(banner).not.toContain('Upload failed.')
  expect(uploadButton()?.textContent).toBe(before)
})

// Base64 is the transport, so the reader has to be byte-exact for every value,
// not just for UTF-8 text. `atob` back gives the check.
const fromBase64 = (text: string): number[] =>
  Array.from(atob(text), (char) => char.charCodeAt(0))

test('a chunk leaves the page as base64 of its bytes, whatever they are', async () => {
  const { readBase64 } = await import('../panel/uploader.ts')
  const bytes = new Uint8Array(256)
  for (let index = 0; index < 256; index += 1) bytes[index] = index
  const text = await readBase64(
    new File([bytes], 'scan.pdf', { type: 'application/pdf' }),
  )
  // No data: prefix: the reader must not depend on a Data URL at all.
  expect(text.startsWith('data:')).toBe(false)
  expect(fromBase64(text)).toEqual(Array.from(bytes))
})

test('a file past the chunk size comes back whole and in order', async () => {
  const { readBase64 } = await import('../panel/uploader.ts')
  const size = 260_000 // several 45 000-byte chunks, i.e. the multi-chunk path
  const bytes = new Uint8Array(size)
  for (let index = 0; index < size; index += 1)
    bytes[index] = (index * 31 + 7) & 0xff
  const file = new File([bytes], 'clip.mp4', { type: 'video/mp4' })
  const pieces: number[] = []
  for (let offset = 0; offset < size; offset += 45_000) {
    const slice = file.slice(offset, Math.min(offset + 45_000, size))
    pieces.push(...fromBase64(await readBase64(slice)))
  }
  expect(pieces).toEqual(Array.from(bytes))
})

test('a drop whose folder walk refuses still lands the files', async () => {
  // Chrome can refuse the entry API on a large drop while the plain file list
  // is still readable; that is a drop that used to disappear.
  const file = new File(['abc'], 'photo.heic', { type: 'image/heic' })
  const entry = {
    isFile: true,
    isDirectory: false,
    name: 'photo.heic',
    file: (_ok: unknown, fail: (error: Error) => void) =>
      fail(new Error('EncodingError')),
  }
  const drop = new Event('drop', { bubbles: true, cancelable: true })
  Object.defineProperty(drop, 'dataTransfer', {
    value: {
      items: [{ webkitGetAsEntry: () => entry }],
      files: [file],
      types: ['Files'],
    },
  })
  document.querySelector('.page')?.dispatchEvent(drop)
  await tick(150)

  const names = Array.from(document.querySelectorAll('.node-name')).map(
    (node) => node.textContent ?? '',
  )
  expect(names).toContain('photo.heic')
})

test('past the file cap the page names both numbers, and the tree names its own', async () => {
  const many = Array.from(
    { length: 5001 },
    (_, index) => new File(['a'], `bulk-${index}.txt`),
  )
  await dropOn(many)

  // The render cap is on drawing, not on sending: the row has to say which, or
  // the files it stops drawing read as files that fell out of the batch.
  const more = document.querySelector('.node-more')?.textContent ?? ''
  expect(more).toContain('the tree stops at 400 entries')
  expect(more).toContain('ticked files still upload')

  uploadButton()?.click()
  await tick(120)

  const banner = document.querySelector('.banner')?.textContent ?? ''
  expect(banner).toContain('Too many files.')
  expect(banner).toMatch(/This batch is [\d,]+ files/)
  expect(banner).toContain('one upload takes at most 5,000')
})
