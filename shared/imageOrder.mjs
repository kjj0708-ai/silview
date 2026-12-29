const collator = new Intl.Collator('ko', { numeric: true, sensitivity: 'base' });
// Ignore image suffixes (including .jpg.webp), but keep dots in names like "컷.15".
const imageSuffix = /(?:\.(?:jpe?g|jfif|png|gif|webp|bmp|avif|svg|ico|heic|heif|tiff?))+$/i;

/**
 * @template {{name: string}} T
 * @param {readonly T[]} files
 * @param {'asc' | 'desc'} [order]
 * @returns {T[]}
 */
export function sortImages(files, order = 'asc') {
  const direction = order === 'desc' ? -1 : 1;
  return files
    .map(file => ({ file, stem: file.name.replace(imageSuffix, '') || file.name }))
    .sort((a, b) => direction * (
      collator.compare(a.stem, b.stem) || collator.compare(a.file.name, b.file.name)
    ))
    .map(({ file }) => file);
}
