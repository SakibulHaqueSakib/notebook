import type { Shell } from '../../shared/types';
import { MEDIA_CHUNK, MiB, mediaLimit, mediaMime } from '../../shared/media';
import { notify, report } from './data';
import { onPhone } from './phone';

let saving = 0;
export const mediaSaving = () => saving > 0;

export async function addMedia(shell: Shell, files: File[], insert: (path: string, name: string) => boolean) {
  saving++;
  try {
    for (const file of files) {
      const name = file.name || 'Screenshot.png';
      const limit = mediaLimit(name, file.size, file.type);
      if (limit) {
        notify(limit);
        continue;
      }
      if (file.size >= 50 * MiB) notify('Files of 50 MB or more make sync slow.');
      const start = await shell.startMedia(name, file.size, file.type);
      if (!report(start)) continue;
      let complete = false;
      let path: string | null = null;
      try {
        for (let at = 0; at < file.size; at += MEDIA_CHUNK) {
          const bytes = new Uint8Array(await file.slice(at, at + MEDIA_CHUNK).arrayBuffer());
          if (!report(await shell.writeMedia(start.value, bytes))) break;
          if (at + bytes.length === file.size) complete = true;
        }
        complete ||= file.size === 0;
      } finally {
        const finished = await shell.finishMedia(start.value, !complete);
        if (report(finished)) path = finished.value;
      }
      if (path && !insert(path, name)) {
        notify('File saved without a link.');
        return;
      }
    }
  } catch { notify('Could not add the file.'); }
  finally { saving--; }
}

function button(words: string, action: () => void, label?: string) {
  const control = document.createElement('button');
  control.type = 'button';
  control.className = 'btn btn-sm';
  control.textContent = words;
  if (label) control.setAttribute('aria-label', label);
  control.addEventListener('click', action);
  return control;
}

function fullPicture(url: string, name: string) {
  const dialog = document.createElement('dialog');
  dialog.className = 'media-full';
  dialog.setAttribute('aria-label', name);
  const image = document.createElement('img');
  image.src = url;
  image.alt = name;
  dialog.append(button('Close', () => dialog.close()), image);
  dialog.addEventListener('close', () => dialog.remove(), { once: true });
  document.body.append(dialog);
  dialog.showModal();
}

export function attachment(shell: Shell, path: string, name: string): HTMLElement {
  const row = document.createElement('span');
  row.className = 'note-media';
  const title = document.createElement('span');
  title.textContent = name || path.slice(6);
  row.append(title);
  const mime = mediaMime(path);
  const picture = mime?.startsWith('image/');
  const clip = mime?.startsWith('video/');
  const commands = () => {
    if (onPhone) return;
    if (/\.pdf$/i.test(path)) row.append(button('Open', () => void shell.openMedia(path, false).then(report), 'Open ' + title.textContent));
    row.append(button('Show in folder', () => void shell.openMedia(path, true).then(report), 'Show in folder: ' + title.textContent));
  };
  if (!picture && (!clip || onPhone)) {
    commands();
    return row;
  }
  void shell.mediaUrl(path).then(url => {
    if (!url) {
      title.textContent += ' · File missing';
      return;
    }
    if (picture) {
      const image = document.createElement('img');
      image.alt = title.textContent;
      image.decoding = 'async';
      const open = button('', () => fullPicture(url, image.alt), 'View full size: ' + image.alt);
      open.className = 'media-picture';
      open.append(image);
      image.addEventListener('error', () => {
        title.textContent += ' · Picture unavailable';
        row.replaceChildren(title);
        commands();
      }, { once: true });
      image.src = url;
      row.replaceChildren(open);
    } else {
      const video = document.createElement('video');
      video.controls = true;
      video.preload = 'metadata';
      video.setAttribute('aria-label', title.textContent);
      video.addEventListener('error', () => {
        title.textContent += ' · Clip will not play here';
        row.replaceChildren(title);
        commands();
      }, { once: true });
      video.src = url;
      row.replaceChildren(video);
    }
  }).catch(() => { title.textContent += ' · File unavailable'; });
  return row;
}
