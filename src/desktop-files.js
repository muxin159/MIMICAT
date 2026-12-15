import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

export function identity(file) {
  const stat = fs.lstatSync(file, { bigint: true });
  if (!stat.ino) throw new Error('文件系统未提供文件标识');
  return [stat.dev, stat.ino, stat.birthtimeNs].join('/');
}

function safeName(name) {
  return typeof name === 'string' && name && name !== '.' && name !== '..' && path.basename(name) === name;
}

function available(dir, name) {
  const { name: stem, ext } = path.parse(name);
  let candidate = name;
  for (let i = 2; ; i++) {
    if (!fs.lstatSync(path.join(dir, candidate), { throwIfNoEntry: false })) return candidate;
    candidate = stem + ' (' + i + ')' + ext;
  }
}

// Write one receipt before each atomic move. An interrupted exit can be recovered on startup.
export function transferDesktopFiles({ boxes, root, desktop, receipts, returning }) {
  let failures = 0;
  fs.mkdirSync(receipts, { recursive: true });
  if (returning) {
    for (const receipt of fs.readdirSync(receipts).filter(name => name.endsWith('.json'))) {
      try {
        const recordPath = path.join(receipts, receipt);
        const { box, name, parked, key } = JSON.parse(fs.readFileSync(recordPath, 'utf8'));
        if (!boxes.some(b => b.id === box) || ![box, name, parked].every(safeName)) continue;
        const source = path.join(desktop, parked);
        if (fs.lstatSync(source, { throwIfNoEntry: false }) && identity(source) === key) {
          const dir = path.join(root, box);
          fs.mkdirSync(dir, { recursive: true });
          fs.renameSync(source, path.join(dir, available(dir, name)));
        }
        fs.unlinkSync(recordPath);
      } catch { failures++; }
    }
  } else {
    for (const { id } of boxes) {
      if (!safeName(id)) continue;
      const dir = path.join(root, id);
      if (!fs.existsSync(dir)) continue;
      for (const name of fs.readdirSync(dir)) {
        try {
          const source = path.join(dir, name);
          const parked = available(desktop, name);
          const record = { box: id, name, parked, key: identity(source) };
          const receipt = path.join(receipts, randomUUID() + '.json');
          fs.writeFileSync(receipt, JSON.stringify(record), { flag: 'wx', flush: true });
          fs.renameSync(source, path.join(desktop, parked));
        } catch { failures++; }
      }
    }
  }
  return failures;
}
