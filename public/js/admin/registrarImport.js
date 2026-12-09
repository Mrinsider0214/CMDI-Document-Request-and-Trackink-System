function decodeXml(text) {
  const node = document.createElement('textarea');
  node.innerHTML = String(text || '');
  return node.value;
}
function textFromXml(xml) {
  return [...xml.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map((item) => decodeXml(item[1])).join('');
}
function columnIndex(address) {
  let value = 0;
  for (const char of address.match(/^[A-Z]+/i)?.[0]?.toUpperCase() || '') value = value * 26 + char.charCodeAt(0) - 64;
  return value - 1;
}
async function unzip(fileBuffer) {
  const view = new DataView(fileBuffer);
  const bytes = new Uint8Array(fileBuffer);
  let end = -1;
  for (let offset = bytes.length - 22; offset >= Math.max(0, bytes.length - 65558); offset -= 1) {
    if (view.getUint32(offset, true) === 0x06054b50) { end = offset; break; }
  }
  if (end < 0) throw new Error('This file is not a valid Excel workbook.');
  const count = view.getUint16(end + 10, true);
  let cursor = view.getUint32(end + 16, true);
  const files = new Map();
  const decoder = new TextDecoder();
  for (let i = 0; i < count; i += 1) {
    if (view.getUint32(cursor, true) !== 0x02014b50) throw new Error('The Excel archive is invalid.');
    const method = view.getUint16(cursor + 10, true);
    const packedSize = view.getUint32(cursor + 20, true);
    const nameLength = view.getUint16(cursor + 28, true);
    const extraLength = view.getUint16(cursor + 30, true);
    const commentLength = view.getUint16(cursor + 32, true);
    const localOffset = view.getUint32(cursor + 42, true);
    const name = decoder.decode(bytes.slice(cursor + 46, cursor + 46 + nameLength));
    const localNameLength = view.getUint16(localOffset + 26, true);
    const localExtraLength = view.getUint16(localOffset + 28, true);
    const dataStart = localOffset + 30 + localNameLength + localExtraLength;
    const packed = bytes.slice(dataStart, dataStart + packedSize);
    let content;
    if (method === 0) content = packed;
    else if (method === 8 && typeof DecompressionStream === 'function') {
      const stream = new Blob([packed]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
      content = new Uint8Array(await new Response(stream).arrayBuffer());
    } else throw new Error('This browser cannot decompress this Excel workbook. Save it as CSV and import again.');
    files.set(name, decoder.decode(content));
    cursor += 46 + nameLength + extraLength + commentLength;
  }
  return files;
}
function parseXlsx(files) {
  const workbook = files.get('xl/workbook.xml');
  const rels = files.get('xl/_rels/workbook.xml.rels');
  if (!workbook || !rels) throw new Error('Excel workbook metadata is missing.');
  const sheets = [...workbook.matchAll(/<sheet\b([^>]*)\/?\s*>/g)].map((match) => Object.fromEntries([...match[1].matchAll(/([\w:]+)="([^"]*)"/g)].map((attr) => [attr[1], decodeXml(attr[2])] )));
  const selected = sheets.find((sheet) => sheet.name === 'Full_AY_Transactions') || sheets[0];
  if (!selected) throw new Error('No worksheet was found in this Excel file.');
  const relation = [...rels.matchAll(/<Relationship\b([^>]*)\/?\s*>/g)].map((match) => Object.fromEntries([...match[1].matchAll(/([\w:]+)="([^"]*)"/g)].map((attr) => [attr[1], decodeXml(attr[2])] ))).find((item) => item.Id === selected['r:id']);
  if (!relation?.Target) throw new Error('The selected worksheet could not be loaded.');
  const path = relation.Target.startsWith('/') ? relation.Target.slice(1) : `xl/${relation.Target.replace(/^\.\//, '')}`;
  const xml = files.get(path);
  if (!xml) throw new Error('The selected worksheet data is missing.');
  const shared = [...(files.get('xl/sharedStrings.xml') || '').matchAll(/<si>([\s\S]*?)<\/si>/g)].map((match) => textFromXml(match[1]));
  const grid = [...xml.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)].map((rowMatch) => {
    const row = [];
    for (const cellMatch of rowMatch[1].matchAll(/<c\b([^>]*)>([\s\S]*?)<\/c>/g)) {
      const attrs = Object.fromEntries([...cellMatch[1].matchAll(/([\w:]+)="([^"]*)"/g)].map((attr) => [attr[1], decodeXml(attr[2])]));
      const raw = cellMatch[2].match(/<v>([\s\S]*?)<\/v>/)?.[1];
      let value = raw === undefined ? textFromXml(cellMatch[2]) : decodeXml(raw);
      if (attrs.t === 's') value = shared[Number(value)] || '';
      else if (attrs.t === 'b') value = value === '1' ? 'TRUE' : 'FALSE';
      row[columnIndex(attrs.r)] = value;
    }
    return row;
  });
  if (!grid.length) return [];
  const headers = grid.shift().map((value) => String(value || '').trim());
  return grid.map((row) => Object.fromEntries(headers.map((header, index) => [header, row[index] ?? ''])));
}
function parseCsv(text) {
  const rows = []; let row = []; let value = ''; let quoted = false;
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];
    if (quoted && char === '"' && text[i + 1] === '"') { value += '"'; i += 1; }
    else if (char === '"') quoted = !quoted;
    else if (char === ',' && !quoted) { row.push(value); value = ''; }
    else if ((char === '\r' || char === '\n') && !quoted) {
      if (char === '\r' && text[i + 1] === '\n') i += 1;
      row.push(value); value = '';
      if (row.some((cell) => cell !== '')) rows.push(row);
      row = [];
    } else value += char;
  }
  if (value || row.length) { row.push(value); rows.push(row); }
  const headers = (rows.shift() || []).map((item) => item.replace(/^\uFEFF/, '').trim());
  return rows.map((items) => Object.fromEntries(headers.map((header, index) => [header, items[index] ?? ''])));
}

export async function readRegistrarImport(file) {
  if (/\.csv$/i.test(file.name)) return parseCsv(await file.text());
  if (/\.xlsx$/i.test(file.name)) return parseXlsx(await unzip(await file.arrayBuffer()));
  throw new Error('Choose an .xlsx or .csv file.');
}
