// The rail page: the shared drop zone and destination field.
import { connectHost } from '@openchamber/sdk';
import { applyHostReady, mountEmpty } from '@openchamber/sdk/ui';

import { mountUploader } from './uploader.ts';

const host = connectHost();
const root = document.querySelector<HTMLElement>('#root');
if (!root) throw new Error('no root');

let mountedDirectory: string | null = null;
let empty = false;

const showEmpty = (): void => {
  if (empty) return;
  empty = true;
  root.replaceChildren();
  mountEmpty(root, {
    title: 'Open a project first',
    body: 'Uploads need an open project for a relative destination. Pick a project in the sidebar.',
  });
};

host.onReady((context) => {
  applyHostReady(context, document.documentElement);
  if (!context.directory) {
    showEmpty();
    return;
  }
  if (context.directory === mountedDirectory) return;
  mountedDirectory = context.directory;
  empty = false;

  root.replaceChildren();
  const page = document.createElement('div');
  page.className = 'page';
  root.append(page);

  mountUploader({
    host,
    root: page,
    directory: context.directory,
    onUploaded: async (result) => {
      const where = result.absolute ?? (result.dest === '.' ? 'the project root' : result.dest);
      await host.toast({
        kind: 'success',
        message: `Uploaded ${result.files.length} ${result.files.length === 1 ? 'file' : 'files'} to ${where}`,
      });
    },
  });
});
