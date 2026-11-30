function safeCell(value) {
  const text = value == null ? '' : String(value);
  const isExactDecimal = /^-?\d+(?:\.\d+)?$/.test(text);
  const protectedText = !isExactDecimal && /^[\s]*[=+@\-]/.test(text) ? `'${text}` : text;
  return `"${protectedText.replaceAll('"', '""')}"`;
}

export function rowsToCsv(columns, rows) {
  return [columns.map((column) => safeCell(column.label)).join(','), ...rows.map((row) => columns.map((column) => safeCell(row[column.key])).join(','))].join('\r\n');
}
