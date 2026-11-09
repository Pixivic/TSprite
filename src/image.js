export const MAX_OUTPUT_PIXELS = 16_777_216;

function checkSize(width, height) {
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1) {
    throw new Error('Output dimensions must be positive whole pixels.');
  }
  if (width * height > MAX_OUTPUT_PIXELS) {
    throw new Error('Output exceeds 16 megapixels. Use a smaller sheet or output scale.');
  }
}

export function scaleLayout(width, height, input = 2, output = 1, direction = 'descale') {
  if (![1, 2, 3, 4, 8, 16].includes(input) || ![1, 2, 3, 4, 8, 16].includes(output) ||
      (direction !== 'descale' && direction !== 'upscale') ||
      (direction === 'descale' && input <= output) ||
      (direction === 'upscale' && input >= output)) {
    throw new Error('Choose a smaller output for Descale or a larger output for Upscale.');
  }
  if (width < input || height < input) {
    throw new Error(`Image must be at least ${input} × ${input}px.`);
  }
  if (width % input || height % input) {
    throw new Error(`Dimensions ${width} × ${height} must be divisible by ${input}.`);
  }
  const outW = (width / input) * output;
  const outH = (height / input) * output;
  checkSize(outW, outH);
  return { outW, outH, sourceW: width, sourceH: height, warning: '' };
}

function gridAxis(length, size, gap, leading) {
  const remaining = length - leading;
  if (remaining < size) throw new Error('Image is smaller than one tile cell with these settings.');
  const count = Math.floor((remaining + gap) / (size + gap));
  const tail = remaining - (count * size + (count - 1) * gap);
  if (tail > gap) {
    throw new Error(
      `Grid does not fit ${length}px. Check input scale, cell size, gap, and edge offset.`,
    );
  }
  return { count };
}

export function tileLayout(width, height, config) {
  const { mode, scale, output, base, gap: gapBase, leading: lead, fill } = config;
  const trail = mode === 'separate' ? 1 : 0;
  if (
    !['stitch', 'separate'].includes(mode) ||
    ![1, 2].includes(scale) ||
    ![1, 2, 3, 4, 8, 16].includes(output) ||
    ![8, 16, 32].includes(base) ||
    ![1, 2].includes(gapBase) ||
    ![0, 1].includes(lead) ||
    !['transparent', 'pink', 'black', 'white'].includes(fill)
  ) {
    throw new Error('Invalid tile settings.');
  }
  const size = base * scale;
  const gap = gapBase * scale;
  const leading = lead * gap;
  const trailing = trail * gap;
  let cols,
    rows,
    widthBeforeScale,
    heightBeforeScale;
  if (mode === 'separate') {
    if (width < size || height < size || width % size || height % size) {
      throw new Error(
        `Separate needs complete ${size} × ${size}px tiles. Source is ${width} × ${height}px.`,
      );
    }
    cols = width / size;
    rows = height / size;
    widthBeforeScale = leading + width + (cols - 1) * gap + trailing;
    heightBeforeScale = leading + height + (rows - 1) * gap + trailing;
  } else {
    const x = gridAxis(width, size, gap, leading);
    const y = gridAxis(height, size, gap, leading);
    cols = x.count;
    rows = y.count;
    widthBeforeScale = cols * size;
    heightBeforeScale = rows * size;
  }
  const outW = (widthBeforeScale * output) / scale;
  const outH = (heightBeforeScale * output) / scale;
  checkSize(widthBeforeScale, heightBeforeScale);
  checkSize(outW, outH);
  return {
    size,
    gap,
    leading,
    cols,
    rows,
    widthBeforeScale,
    heightBeforeScale,
    outW,
    outH,
    warning: '',
  };
}

async function decodeImage(file) {
  if (typeof createImageBitmap === 'function') {
    try {
      return await createImageBitmap(file);
    } catch {
    }
  }
  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    return image;
  } catch {
    throw new Error('Cannot decode this image. Check the file or export it as PNG.');
  } finally {
    URL.revokeObjectURL(url);
  }
}

function canvasContext(width, height) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d', { alpha: true });
  if (!context) throw new Error('Cannot allocate an image canvas. Try a smaller sheet.');
  context.imageSmoothingEnabled = false;
  return context;
}

function encodePNG(canvas) {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => (blob ? resolve(blob) : reject(new Error('PNG encoding failed.'))),
      'image/png',
    );
  });
}

export async function processImage(file, config) {
  const image = await decodeImage(file);
  const canvases = [];
  const create = (width, height) => {
    const context = canvasContext(width, height);
    canvases.push(context.canvas);
    return context;
  };
  try {
    const width = image.width;
    const height = image.height;
    let layout, context;
    if (config.mode === 'scale') {
      layout = scaleLayout(width, height, config.scale, config.output, config.direction);
      context = create(layout.outW, layout.outH);
      context.drawImage(image, 0, 0, layout.sourceW, layout.sourceH,
        0, 0, layout.outW, layout.outH);
    } else {
      layout = tileLayout(width, height, config);
      const { cols, rows, size, gap, leading, widthBeforeScale, heightBeforeScale } = layout;
      const separate = config.mode === 'separate';
      context = create(widthBeforeScale, heightBeforeScale);
      if (separate && config.fill !== 'transparent') {
        context.fillStyle = config.fill === 'pink' ? '#ff1493' : config.fill;
        context.fillRect(0, 0, widthBeforeScale, heightBeforeScale);
      }
      for (let row = 0; row < rows; row++) {
        for (let col = 0; col < cols; col++) {
          const gridX = leading + col * (size + gap);
          const gridY = leading + row * (size + gap);
          const sourceX = separate ? col * size : gridX;
          const sourceY = separate ? row * size : gridY;
          const destX = separate ? gridX : col * size;
          const destY = separate ? gridY : row * size;
          if (separate) context.clearRect(destX, destY, size, size);
          context.drawImage(image, sourceX, sourceY, size, size, destX, destY, size, size);
        }
        if (row % 32 === 0) await new Promise((resolve) => setTimeout(resolve, 0));
      }
      if (config.output !== config.scale) {
        const scaled = create(layout.outW, layout.outH);
        scaled.drawImage(context.canvas, 0, 0, layout.outW, layout.outH);
        context = scaled;
      }
    }
    const blob = await encodePNG(context.canvas);
    return { width, height, outW: layout.outW, outH: layout.outH, warning: layout.warning, blob };
  } finally {
    if (typeof image.close === 'function') image.close();
    for (const canvas of canvases) {
      canvas.width = 0;
      canvas.height = 0;
    }
  }
}
