export const CSV_PARSE_OPTIONS = {
  headers: (headers) => headers.map((header) => header?.trim()),
  trim: true,
  ignoreEmpty: true,
  // Some feeds have rows with more values than header columns; drop the extras
  discardUnmappedColumns: true,
}
