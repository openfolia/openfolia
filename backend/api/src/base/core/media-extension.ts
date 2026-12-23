/**
 * A media file's extension, from its stored type; `.bin` for a type not listed. For the files a
 * package holds (an iiRDS or DITA package, the offline package).
 */
export function mediaExtension(type: string): string {
  return Object.hasOwn(MEDIA_EXTENSIONS, type)
    ? (MEDIA_EXTENSIONS[type] as string)
    : '.bin';
}

const MEDIA_EXTENSIONS: Readonly<Record<string, string>> = {
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/gif': '.gif',
  'image/webp': '.webp',
  'image/svg+xml': '.svg',
  'application/pdf': '.pdf',
  'application/msword': '.doc',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document':
    '.docx',
  'application/vnd.ms-excel': '.xls',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': '.xlsx',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation':
    '.pptx',
  'application/vnd.oasis.opendocument.text': '.odt',
  'application/vnd.oasis.opendocument.spreadsheet': '.ods',
  'application/xml': '.xml',
  'text/xml': '.xml',
  'image/tiff': '.tif',
  'application/zip': '.zip',
  'application/json': '.json',
  'text/plain': '.txt',
  'text/csv': '.csv',
  'video/mp4': '.mp4',
  'audio/mpeg': '.mp3',
};
