import { execFileSync } from 'node:child_process';
import { SHELL_CLSIDS } from './native-shell.js';

const HIDE_KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\HideDesktopIcons\\NewStartPanel';
const CLASSIC_HIDE_KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\HideDesktopIcons\\ClassicStartMenu';

export const SHELL_ICON_CLSIDS = Object.freeze(Object.fromEntries(
  Object.entries(SHELL_CLSIDS).map(([clsid, kind]) => [kind, clsid]),
));

export function desiredShellKinds(boxes) {
  const kinds = new Set();
  for (const box of Array.isArray(boxes) ? boxes : []) {
    for (const item of Array.isArray(box?.virtuals) ? box.virtuals : []) {
      if (SHELL_ICON_CLSIDS[item?.kind]) kinds.add(item.kind);
    }
  }
  return kinds;
}

/*
 * managed: { [kind]: { new: boolean|null, classic: boolean|null } }
 * - The entry stores what the desktop looked like before MIMICAT hid it.
 * - `null` means the registry value did not exist.
 * - Only entries MIMICAT created are restored; icons the user already hid stay hidden.
 */
export function syncShellIcons({ boxes, managed, adapter, enabled = true }) {
  const next = { ...(managed && typeof managed === 'object' ? managed : {}) };
  const desired = enabled ? desiredShellKinds(boxes) : new Set();
  let changed = false;
  for (const kind of Object.keys(SHELL_ICON_CLSIDS)) {
    if (desired.has(kind)) {
      if (!next[kind]) {
        next[kind] = adapter.read(kind);
        adapter.hide(kind);
        changed = true;
      }
    } else if (next[kind]) {
      adapter.restore(kind, next[kind]);
      delete next[kind];
      changed = true;
    }
  }
  return { managed: next, changed };
}

export function restoreManagedShellIcons(managed, adapter) {
  let changed = false;
  for (const [kind, original] of Object.entries(managed && typeof managed === 'object' ? managed : {})) {
    if (!SHELL_ICON_CLSIDS[kind]) continue;
    adapter.restore(kind, original);
    changed = true;
  }
  if (changed) adapter.refresh();
}

function readRegistryValue(key, clsid) {
  try {
    const output = execFileSync('reg.exe', ['query', key, '/v', clsid], {
      encoding: 'utf8', windowsHide: true, timeout: 3000,
    });
    const match = /REG_DWORD\s+0x([0-9a-f]+)/i.exec(output);
    if (!match) return null;
    return Number.parseInt(match[1], 16) !== 0;
  } catch {
    return null;
  }
}

function writeRegistryValue(key, clsid, value) {
  try {
    if (value === null || value === undefined) {
      execFileSync('reg.exe', ['delete', key, '/v', clsid, '/f'], { windowsHide: true, timeout: 3000 });
    } else {
      execFileSync('reg.exe', ['add', key, '/v', clsid, '/t', 'REG_DWORD', '/d', value ? '1' : '0', '/f'], {
        windowsHide: true, timeout: 3000,
      });
    }
    return true;
  } catch {
    return false;
  }
}

export function createShellIconRegistry(addon) {
  return {
    read(kind) {
      const clsid = SHELL_ICON_CLSIDS[kind];
      if (!clsid) return { new: null, classic: null };
      return {
        new: readRegistryValue(HIDE_KEY, clsid),
        classic: readRegistryValue(CLASSIC_HIDE_KEY, clsid),
      };
    },
    hide(kind) {
      const clsid = SHELL_ICON_CLSIDS[kind];
      if (!clsid) return;
      writeRegistryValue(HIDE_KEY, clsid, true);
      writeRegistryValue(CLASSIC_HIDE_KEY, clsid, true);
    },
    restore(kind, original) {
      const clsid = SHELL_ICON_CLSIDS[kind];
      if (!clsid) return;
      writeRegistryValue(HIDE_KEY, clsid, original?.new ?? null);
      writeRegistryValue(CLASSIC_HIDE_KEY, clsid, original?.classic ?? null);
    },
    refresh() {
      try {
        if (addon?.refreshDesktop) {
          addon.refreshDesktop();
          return;
        }
      } catch { /* 回退 */ }
      try { execFileSync('ie4uinit.exe', ['-show'], { windowsHide: true, timeout: 3000 }); } catch { /* 忽略 */ }
    },
  };
}
