import path from 'node:path';

export const SHELL_CLSIDS = Object.freeze({
  '{20D04FE0-3AEA-1069-A2D8-08002B30309D}': 'thispc',
  '{F02C1A0D-BE21-4350-88B0-7367FC96EF3C}': 'network',
  '{26EE0668-A00A-44D7-9371-BEB064C98683}': 'controlpanel',
  '{645FF040-5081-101B-9F08-00AA002F954E}': 'recyclebin',
  '{59031A47-3F72-44A7-89C5-5595FE6B30EE}': 'user',
});

export function shellKindFromName(name, profile = process.env.USERPROFILE) {
  const text = String(name ?? '').replace(/\0+$/g, '').trim();
  if (!text) return '';
  const match = text.match(/\{[0-9a-fA-F-]{36}\}/)?.[0];
  if (match) return SHELL_CLSIDS[match.toUpperCase()] ?? '';
  if (!profile) return '';
  try {
    if (path.resolve(text).toLowerCase() === path.resolve(profile).toLowerCase()) return 'user';
  } catch { /* 非路径 */ }
  return '';
}
