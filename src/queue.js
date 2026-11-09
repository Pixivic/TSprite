const MAX_FILES = 500;
const MAX_FILE_BYTES = 128 * 1024 * 1024;
const IMAGE_EXTENSION = /\.(png|webp|jpe?g|bmp)$/i;

export function outputNames(files, suffix) {
  const names = new Map();
  const used = new Set();
  for (const entry of files) {
    let stem = entry.file.name
      .replace(/\.[^.]*$/, '')
      .replace(/[\\/:*?"<>|\x00-\x1f]/g, '_')
      .trim()
      .replace(/[. ]+$/, '');
    if (!stem) stem = 'sprite';
    if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(stem)) stem = '_' + stem;
    const base = stem + suffix;
    let name = `${base}.png`;
    let number = 2;
    while (used.has(name.toLowerCase())) name = `${base}_${number++}.png`;
    used.add(name.toLowerCase());
    names.set(entry.id, name);
  }
  return names;
}

function resetResult(entry) {
  if (entry.outputURL) URL.revokeObjectURL(entry.outputURL);
  entry.outputURL = null;
  entry.blob = null;
  entry.status = 'queued';
  entry.error = '';
  entry.warning = '';
  entry.outW = 0;
  entry.outH = 0;
}

export class ImageQueue {
  files = [];
  busy = false;
  nextId = 1;

  add(files) {
    if (this.busy) return [];
    const skipped = [];
    for (const file of files) {
      let reason;
      if (!IMAGE_EXTENSION.test(file.name) || !file.size) reason = 'unsupported or empty';
      else if (file.size > MAX_FILE_BYTES) reason = 'over 128 MB';
      else if (this.files.length >= MAX_FILES) reason = 'queue is full (500 files)';
      if (reason) {
        skipped.push(`${file.name}: ${reason}`);
        continue;
      }
      this.files.push({
        id: this.nextId++,
        file,
        originalURL: URL.createObjectURL(file),
        outputURL: null,
        blob: null,
        status: 'queued',
        error: '',
        warning: '',
        width: 0,
        height: 0,
        outW: 0,
        outH: 0,
      });
    }
    return skipped;
  }

  remove(id) {
    if (this.busy) return;
    const index = this.files.findIndex((entry) => entry.id === id);
    if (index === -1) return;
    const [entry] = this.files.splice(index, 1);
    resetResult(entry);
    URL.revokeObjectURL(entry.originalURL);
  }

  clear() {
    if (this.busy) return;
    for (const entry of this.files) {
      resetResult(entry);
      URL.revokeObjectURL(entry.originalURL);
    }
    this.files.length = 0;
  }

  invalidate() {
    if (!this.busy) this.files.forEach(resetResult);
  }

  async run(config, process, onChange) {
    if (this.busy) return;
    const pending = this.files.filter((entry) => entry.status !== 'done');
    if (!pending.length) return;
    this.busy = true;
    let finished = 0;
    try {
      for (const entry of pending) {
        entry.status = 'working';
        entry.error = '';
        onChange(finished, pending.length);
        try {
          const result = await process(entry.file, config);
          resetResult(entry);
          Object.assign(entry, result, {
            outputURL: URL.createObjectURL(result.blob),
            status: 'done',
          });
        } catch (error) {
          resetResult(entry);
          entry.status = 'error';
          entry.error = error.message;
        }
        finished++;
        onChange(finished, pending.length);
        await new Promise((resolve) => setTimeout(resolve, 0));
      }
    } finally {
      this.busy = false;
      onChange(finished, pending.length);
    }
  }
}
