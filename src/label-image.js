// Geometry is only a reading aid. It never supplies or changes label text.
export function labelRegion(value) {
  if (!value || !Array.isArray(value.box) || value.box.length !== 4 ||
      !value.box.every(n => Number.isFinite(n) && n >= 0 && n <= 1000)) return null;
  const [left, top, right, bottom] = value.box;
  if (right - left < 15 || bottom - top < 15) return null;
  return {box: [...value.box], rotate: [0, 90, 180, 270].includes(value.rotate) ? value.rotate : 0};
}

export async function labelCrops(images, bytes, items) {
  if (!images) return [];
  const regions = [];
  for (const item of items) {
    const region = labelRegion(item?.region);
    if (!region) continue;
    const [left, top, right, bottom] = region.box;
    const duplicate = regions.some(existing => {
      const [x1, y1, x2, y2] = existing.box;
      const overlap = Math.max(0, Math.min(right, x2) - Math.max(left, x1)) *
        Math.max(0, Math.min(bottom, y2) - Math.max(top, y1));
      const smaller = Math.min((right-left)*(bottom-top), (x2-x1)*(y2-y1));
      return overlap / smaller > .8;
    });
    if (!duplicate) regions.push(region);
    if (regions.length === 3) break;
  }
  let timer;
  try {
    return await Promise.race([
      new Promise(resolve => { timer = setTimeout(() => resolve([]), 2500); }),
      (async () => {
        const stream = () => new Blob([bytes]).stream();
        const {width, height} = await images.info(stream());
        if (!(width > 0 && height > 0)) return [];
        // If a reader could not locate the sticker, two overlapping views
        // still give small print more pixels without discarding the original.
        if (!regions.length && Math.max(width, height) >= 800) {
          regions.push(...(height >= width
            ? [{box:[0,0,1000,600],rotate:0},{box:[0,400,1000,1000],rotate:0}]
            : [{box:[0,0,600,1000],rotate:0},{box:[400,0,1000,1000],rotate:0}]));
        }
        const results = await Promise.allSettled(regions.map(async ({box, rotate}) => {
          // Margin preserves characters near a curved or folded sticker edge.
          const padX = Math.max(10, (box[2] - box[0]) * .08);
          const padY = Math.max(10, (box[3] - box[1]) * .08);
          const left = Math.max(0, Math.floor((box[0] - padX) * width / 1000));
          const top = Math.max(0, Math.floor((box[1] - padY) * height / 1000));
          const right = Math.min(width, Math.ceil((box[2] + padX) * width / 1000));
          const bottom = Math.min(height, Math.ceil((box[3] + padY) * height / 1000));
          if (right - left < 48 || bottom - top < 48) return null;
          const result = await images.input(stream())
            .transform({trim: {left, top, right: width - right, bottom: height - bottom}})
            .transform({rotate})
            .transform({width: 1600, height: 1600, fit: 'scale-down'})
            .output({format: 'image/jpeg', quality: 95});
          const crop = new Uint8Array(await result.response().arrayBuffer());
          return crop.length && crop.length <= 2 * 1024 * 1024 ? crop : null;
        }));
        return results.filter(r => r.status === 'fulfilled' && r.value).map(r => r.value);
      })(),
    ]);
  } catch { return []; }
  finally { clearTimeout(timer); }
}

export const LABEL_IMAGE_GUIDANCE = `Для каждой этикетки добавь region:{"box":[left,top,right,bottom],"rotate":0}: рамка всей наклейки в координатах от 0 до 1000 относительно исходного фото; rotate — поворот по часовой стрелке 0/90/180/270 для горизонтального чтения. Если рамку определить нельзя, region=null. Рамка — только помощь для приближения, не признак достоверности текста. Температурный диапазон может переноситься на следующую строку: например «(+2» и «+6)» — один диапазон +2…+6; не путай его с датами. Частично закрытое название перепиши только в видимой части, не достраивай бренд. Складка или пятно вне текста сами по себе не делают читаемые даты нечитаемыми. Размытые цифры не восстанавливай по ожидаемому сроку продукта.`;
