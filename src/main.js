
import { processImage } from '#image';
import { ImageQueue, outputNames } from '#queue';
import { createZip } from '#zip';
import { keepDesktopAlive, isDesktop, getNativeFolder, chooseNativeFolder, saveNativeOutput } from '#desktop';

const get = (id) => document.getElementById(id);
const queues = { scale: new ImageQueue(), tile: new ImageQueue() };
const messages = { scale: { text: '', error: false }, tile: { text: '', error: false } };
const cards = new WeakMap();
const progress = { scale: null, tile: null };
let active = 'scale';
const scaleChoices = { descale: { input: 2, output: 1 }, upscale: { input: 1, output: 2 } };
let ready = false;

function configFor(tool) {
  if (tool === 'scale') {
    return {
      mode: 'scale',
      scale: Number(get('scale-input').value),
      output: Number(get('scale-output').value),
      direction: get('scale-operation').value,
    };
  }
  const scale = Number(get('tile-scale').value);
  return {
    mode: get('tile-operation').value,
    scale,
    output: Number(get('tile-output').value) || scale,
    base: Number(get('tile-base').value),
    gap: Number(get('tile-gap').value),
    leading: 0,
    fill: get('tile-fill').value,
  };
}

function suffixFor(tool) {
  if (tool === 'scale') return '';
  return get('tile-operation').value === 'separate' ? '_separated' : '_stitched';
}

function sizeText(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1048576) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1048576).toFixed(2)} MB`;
}

function setMessage(tool, text, error = false) {
  messages[tool] = { text, error };
  if (tool === active) render();
}

function download(blob, filename) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

function enablePreviewNavigation(viewport) {
  const image = viewport.querySelector('img');
  const indicator = document.createElement('span');
  indicator.className = 'zoom-indicator';
  indicator.setAttribute('aria-live', 'off');
  indicator.hidden = true;
  viewport.append(indicator);
  viewport.title = 'Mouse wheel: zoom | Hold left mouse button: pan | Double-click: reset';
  image.draggable = false;
  let zoom = 1;
  let panX = 0;
  let panY = 0;
  let dragging = false;
  let lastX = 0;
  let lastY = 0;

  function applyView(showLevel = false) {
    image.style.transform = `translate(${panX}px, ${panY}px) scale(${zoom})`;
    if (showLevel) {
      indicator.hidden = false;
      indicator.textContent = `${Math.round(zoom * 100)}%`;
    }
  }

  viewport.addEventListener('wheel', (event) => {
    event.preventDefault();
    event.stopPropagation();
    if (event.deltaY === 0) return;
    const next = Math.min(32, Math.max(0.25, zoom * (event.deltaY < 0 ? 1.5 : 1 / 1.5)));
    if (next === zoom) return;
    const bounds = viewport.getBoundingClientRect();
    const x = event.clientX - bounds.left - bounds.width / 2;
    const y = event.clientY - bounds.top - bounds.height / 2;
    const ratio = next / zoom;
    panX = x - (x - panX) * ratio;
    panY = y - (y - panY) * ratio;
    zoom = next;
    applyView(true);
  }, { passive: false, capture: true });

  function move(event) {
    if (!dragging) return;
    panX += event.clientX - lastX;
    panY += event.clientY - lastY;
    lastX = event.clientX;
    lastY = event.clientY;
    applyView(true);
  }

  function stop() {
    dragging = false;
    viewport.classList.remove('dragging');
    window.removeEventListener('mousemove', move);
    window.removeEventListener('mouseup', stop);
    window.removeEventListener('blur', stop);
  }

  viewport.addEventListener('mousedown', (event) => {
    if (event.button !== 0 || dragging) return;
    event.preventDefault();
    dragging = true;
    lastX = event.clientX;
    lastY = event.clientY;
    viewport.classList.add('dragging');
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', stop);
    window.addEventListener('blur', stop);
  });

  viewport.addEventListener('dblclick', (event) => {
    event.preventDefault();
    stop();
    zoom = 1;
    panX = 0;
    panY = 0;
    applyView(true);
  });

  return () => {
    stop();
    zoom = 1;
    panX = 0;
    panY = 0;
    indicator.hidden = true;
    applyView();
  };
}

let outputFolder = null;

async function allowOutputFolderWrite(prompt = false) {
  if (!outputFolder) return false;
  if (outputFolder.native) return true;
  if (typeof outputFolder.queryPermission !== 'function') return true;
  let status = await outputFolder.queryPermission({ mode: 'readwrite' });
  if (status !== 'granted' && prompt && typeof outputFolder.requestPermission === 'function') {
    status = await outputFolder.requestPermission({ mode: 'readwrite' });
  }
  return status === 'granted';
}

function displayNativeFolder(path) {
  const name = path.split(/[\\/]/).filter(Boolean).pop() || path;
  outputFolder = { native: true, path, name };
  const pathField = get('output-path');
  pathField.readOnly = true;
  pathField.value = path;
  pathField.title = path;
}

async function restoreOutputFolder() {
  if (!isDesktop) return;
  try {
    const stored = await getNativeFolder();
    if (!stored.path) return;
    displayNativeFolder(stored.path);
    if (!stored.available) {
      setMessage(active, 'The remembered output folder is unavailable. Choose a new folder.', true);
    }
  } catch (error) {
    setMessage(active, `Could not load the saved output folder: ${error.message}`, true);
  }
}

async function chooseOutputFolder() {
  if (isDesktop) {
    try {
      const chosen = await chooseNativeFolder();
      if (chosen.cancelled) return;
      displayNativeFolder(chosen.path);
      setMessage(active, '');
    } catch (error) {
      setMessage(active, `Could not select output folder: ${error.message}`, true);
    }
    return;
  }
  if (typeof window.showDirectoryPicker !== 'function') {
    setMessage(active, 'Folder selection requires Chrome or Edge. Downloads remain available.', true);
    return;
  }
  try {
    const picked = await window.showDirectoryPicker({ mode: 'readwrite', id: 'tsprite-output' });
    if (!picked) return;
    outputFolder = picked;
    const name = picked.name || 'Selected folder';
    const pathField = get('output-path');
    pathField.readOnly = false;
    pathField.value = name;
    pathField.title = 'Paste a full path from File Explorer to display it. Files use the selected folder.';
    setMessage(active, '');
  } catch (error) {
    if (error?.name === 'AbortError') return;
    setMessage(active, `Could not select output folder: ${error.message}`, true);
  }
}

async function saveOutput(blob, filename) {
  if (!outputFolder) {
    download(blob, filename);
    return 'download';
  }
  if (outputFolder.native) return saveNativeOutput(blob, filename);
  if (!(await allowOutputFolderWrite(false))) {
    throw new Error('Write access to the output folder has expired. Choose it again.');
  }
  const safe = filename.replace(/[\\/:*?"<>|\x00-\x1f]/g, '_');
  const dot = safe.lastIndexOf('.');
  const stem = dot > 0 ? safe.slice(0, dot) : safe;
  const ext = dot > 0 ? safe.slice(dot) : '';
  let candidate = safe;
  for (let index = 1; index <= 9999; index++) {
    try {
      await outputFolder.getFileHandle(candidate);
      candidate = `${stem} (${index})${ext}`;
    } catch (error) {
      if (error?.name === 'NotFoundError') break;
      throw error;
    }
    if (index === 9999) throw new Error('Too many versions of this filename.');
  }
  const target = await outputFolder.getFileHandle(candidate, { create: true });
  const writer = await target.createWritable();
  try {
    await writer.write(blob);
    await writer.close();
  } catch (error) {
    try { await writer.abort(); } catch {}
    throw error;
  }
  return 'folder';
}

function fileCard(entry, filename, busy) {
  let cached = cards.get(entry);
  if (!cached) {
    const element = get('file-card').content.firstElementChild.cloneNode(true);
    element.querySelector('.thumbnail').src = entry.originalURL;
    element.querySelector('h3').textContent = entry.file.name;
    element.querySelector('.remove').dataset.remove = entry.id;
    element.querySelector('.remove').setAttribute('aria-label', `Remove ${entry.file.name}`);
    element.querySelector('.download').dataset.download = entry.id;
    cached = { element, signature: '', resetViews: [...element.querySelectorAll('.preview')].map(enablePreviewNavigation), outputURL: null };
    cards.set(entry, cached);
  }
  const signature = JSON.stringify([
    entry.status,
    entry.error,
    entry.warning,
    entry.outputURL,
    filename,
    busy,
  ]);
  if (cached.signature === signature) return cached.element;
  cached.signature = signature;
  const card = cached.element;
  const select = (name) => card.querySelector(name);
  select('.dimensions').textContent =
    (entry.width ? `${entry.width} × ${entry.height} · ` : '') + sizeText(entry.file.size);
  select('.file-status').textContent = {
    queued: 'Queued',
    working: 'Processing',
    done: 'Done',
    error: 'Error',
  }[entry.status];
  select('.file-status').dataset.status = entry.status;
  select('.remove').disabled = busy;
  select('.download').disabled = busy;
  select('.file-error').hidden = !entry.error;
  select('.file-error').textContent = entry.error;
  select('.result').hidden = entry.status !== 'done';
  if (entry.status === 'done') {
    if (cached.outputURL !== entry.outputURL) {
      cached.resetViews.forEach((reset) => reset());
      cached.outputURL = entry.outputURL;
    }
    select('.source').src = entry.originalURL;
    select('.output').src = entry.outputURL;
    select('.source-size').textContent = `${entry.width} × ${entry.height}`;
    select('.result-size').textContent = `${entry.outW} × ${entry.outH}`;
    select('.file-warning').hidden = !entry.warning;
    select('.file-warning').textContent = entry.warning;
    select('.output-name').textContent = `${filename} · ${sizeText(entry.blob.size)}`;
  }
  return card;
}

function render() {
  const queue = queues[active];
  const done = queue.files.filter((entry) => entry.status === 'done').length;
  const config = configFor(active);
  for (const tool of ['scale', 'tile']) {
    get(tool + '-tab').setAttribute('aria-pressed', String(tool === active));
    get(tool + '-settings').hidden = tool !== active;
    for (const control of get(tool + '-settings').elements)
      control.disabled = !ready || queues[tool].busy;
  }
  if (ready && !queues.tile.busy) {
    const stitch = get('tile-operation').value === 'stitch';
    get('tile-fill').disabled = stitch;
  }
  get('queue-title').textContent = active === 'scale' ? 'Sprites' : 'Tile sheets';
  get('drop-label').textContent =
    active === 'scale' ? 'Drop sprites here' : 'Drop tile sheets here';
  get('run').textContent =
    active === 'scale'
      ? `${config.direction === 'descale' ? 'Descale' : 'Upscale'} all to ${config.output}×`
      : config.mode === 'stitch'
        ? 'Stitch all tiles'
        : 'Separate all tiles';
  get('run').disabled = !ready || queue.busy || done === queue.files.length;
  get('export').disabled = queue.busy || !done;
  get('clear').disabled = queue.busy || !queue.files.length;
  get('browse').disabled = !ready || queue.busy;
  get('file-input').disabled = !ready || queue.busy;
  get('choose-output-folder').disabled = queues.scale.busy || queues.tile.busy;
  get('empty').hidden = !!queue.files.length;
  get('file-list').hidden = !queue.files.length;
  const names = outputNames(queue.files, suffixFor(active));
  const elements = queue.files.map((entry) => fileCard(entry, names.get(entry.id), queue.busy));
  const list = get('file-list');
  if (
    list.children.length !== elements.length ||
    elements.some((element, index) => list.children[index] !== element)
  ) {
    list.replaceChildren(...elements);
  }
  const currentProgress = progress[active];
  get('progress').hidden = !currentProgress;
  if (currentProgress) {
    get('progress').max = currentProgress.total;
    get('progress').value = currentProgress.finished;
  }
  get('status').textContent = messages[active].text;
  get('status').classList.toggle('error', messages[active].error);
}

function addFiles(files) {
  if (!ready) return;
  const skipped = queues[active].add(files);
  setMessage(
    active,
    skipped.length ? `${skipped.length} skipped. ${skipped[0]}` : '',
    skipped.length > 0,
  );
}

async function run() {
  const tool = active;
  const queue = queues[tool];
  if (!ready || queue.busy || !queue.files.some((entry) => entry.status !== 'done')) return;
  setMessage(tool, '');
  const newEntries = new Set(queue.files.filter((entry) => entry.status !== 'done'));
  try {
    if (outputFolder && !(await allowOutputFolderWrite(true))) {
      setMessage(tool, 'Output folder permission was not granted. Choose another folder or try again.', true);
      return;
    }
    await queue.run(configFor(tool), processImage, (finished, total) => {
      progress[tool] = { finished, total };
      if (active === tool) render();
    });
    let saved = 0;
    let saveFailure = null;
    if (outputFolder) {
      const names = outputNames(queue.files, suffixFor(tool));
      for (const entry of queue.files) {
        if (!newEntries.has(entry) || entry.status !== 'done') continue;
        try {
          await saveOutput(entry.blob, names.get(entry.id));
          saved++;
        } catch (error) {
          saveFailure = error;
          break;
        }
      }
    }
    const failures = queue.files.filter((entry) => entry.status === 'error').length;
    if (saveFailure) {
      setMessage(tool, `Saved ${saved} PNG(s); could not save the rest: ${saveFailure.message}`, true);
      return;
    }
    if (saved) setMessage(tool, `Saved ${saved} PNG(s) to ${outputFolder.name}.${failures ? ` ${failures} conversion(s) failed.` : ''}`, failures > 0);
    else setMessage(
      tool,
      failures
        ? `${failures} file${failures === 1 ? '' : 's'} could not be processed. Check the queue.`
        : '',
      failures > 0,
    );
  } catch (error) {
    setMessage(tool, error.message, true);
  } finally {
    progress[tool] = null;
    render();
  }
}

async function exportZip() {
  const tool = active;
  const queue = queues[tool];
  const done = queue.files.filter((entry) => entry.status === 'done');
  if (queue.busy || !done.length) return;
  const names = outputNames(queue.files, suffixFor(tool));
  const name =
    tool === 'scale'
      ? `TSprite_Sprites_${configFor(tool).output}x.zip`
      : `TSprite_${configFor(tool).mode === 'stitch' ? 'Stitched' : 'Separated'}_Tiles.zip`;
  queue.busy = true;
  setMessage(tool, 'Preparing ZIP…');
  try {
    const zip = await createZip(
      done.map((entry) => ({ name: names.get(entry.id), blob: entry.blob })),
      (finished, total) => {
        progress[tool] = { finished, total };
        if (active === tool) render();
      },
    );
    const savedTo = await saveOutput(zip, name);
    setMessage(tool, savedTo === 'folder' ? `ZIP saved to ${outputFolder.name}.` : '');
  } catch (error) {
    setMessage(tool, error.message, true);
  } finally {
    queue.busy = false;
    progress[tool] = null;
    render();
  }
}

for (const tool of ['scale', 'tile']) {
  get(tool + '-tab').addEventListener('click', () => {
    active = tool;
    render();
  });
  get(tool + '-settings').addEventListener('submit', (event) => event.preventDefault());
}
get('browse').addEventListener('click', () => get('file-input').click());
get('choose-output-folder').addEventListener('click', chooseOutputFolder);
get('output-path').addEventListener('change', () => {
  if (!outputFolder || outputFolder.native) return;
  const field = get('output-path');
  const path = field.value.trim().replace(/[\\/]+$/, '');
  const name = outputFolder.name || 'Selected folder';
  const isAbsolute = /^[a-z]:\\/i.test(path) || /^\\\\[^\\]+\\[^\\]+/.test(path);
  const basename = path.split(/[\\/]/).pop();
  if (!isAbsolute || basename.toLowerCase() !== name.toLowerCase()) {
    field.value = name;
    setMessage(active, 'Paste a complete Windows path ending with the selected folder name.', true);
    return;
  }
  field.value = path;
  setMessage(active, 'Full path displayed. Files will still save to the folder selected with Choose.');
});
get('file-input').addEventListener('change', (event) => {
  addFiles(event.target.files);
  event.target.value = '';
});
get('run').addEventListener('click', run);
get('export').addEventListener('click', exportZip);
get('clear').addEventListener('click', () => {
  queues[active].clear();
  setMessage(active, '');
});
get('file-list').addEventListener('click', async (event) => {
  const button = event.target.closest('button');
  if (!button || queues[active].busy) return;
  if (button.dataset.remove) {
    queues[active].remove(Number(button.dataset.remove));
    render();
  }
  if (button.dataset.download) {
    const queue = queues[active];
    const entry = queue.files.find((item) => item.id === Number(button.dataset.download));
    if (entry?.blob) {
      try {
        const target = await saveOutput(entry.blob, outputNames(queue.files, suffixFor(active)).get(entry.id));
        if (target === 'folder') setMessage(active, `PNG saved to ${outputFolder.name}.`);
      } catch (error) {
        setMessage(active, `PNG was not saved: ${error.message}`, true);
      }
    }
  }
});
get('tile-settings').addEventListener('change', () => {
  queues.tile.invalidate();
  setMessage('tile', '');
});
function updateScaleOptions() {
  const mode = get('scale-operation').value;
  const input = Number(get('scale-input').value);
  const output = Number(get('scale-output').value);
  for (const option of get('scale-input').options) {
    option.disabled = mode === 'descale' ? Number(option.value) <= output : Number(option.value) >= output;
  }
  for (const option of get('scale-output').options) {
    option.disabled = mode === 'descale' ? Number(option.value) >= input : Number(option.value) <= input;
  }
}
get('scale-settings').addEventListener('change', (event) => {
  if (event.target.id === 'scale-operation') {
    const selection = scaleChoices[event.target.value];
    get('scale-input').value = String(selection.input);
    get('scale-output').value = String(selection.output);
  } else {
    scaleChoices[get('scale-operation').value] = {
      input: Number(get('scale-input').value),
      output: Number(get('scale-output').value),
    };
  }
  updateScaleOptions();
  queues.scale.invalidate();
  setMessage('scale', '');
});
for (const type of ['dragover', 'drop'])
  document.addEventListener(type, (event) => event.preventDefault());
for (const type of ['dragenter', 'dragover'])
  get('dropzone').addEventListener(type, (event) => {
    event.preventDefault();
    if (!queues[active].busy) get('dropzone').classList.add('dragging');
  });
for (const type of ['dragleave', 'drop'])
  get('dropzone').addEventListener(type, () => get('dropzone').classList.remove('dragging'));
get('dropzone').addEventListener('drop', (event) => addFiles(event.dataTransfer.files));
document.addEventListener('keydown', (event) => {
  if (!(event.ctrlKey || event.metaKey) || event.altKey) return;
  if (event.key.toLowerCase() === 'o') {
    event.preventDefault();
    if (!queues[active].busy) get('file-input').click();
  } else if (event.key === 'Enter') {
    event.preventDefault();
    run();
  }
});

updateScaleOptions();
ready = true;
render();
keepDesktopAlive((message) => setMessage(active, message, true));
void restoreOutputFolder();

