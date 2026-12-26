import { describe, expect, test } from 'vitest';
import { ICONS } from '../../src/ui/icons/icons.ts';
import { iconInSlot, iconNamed } from '../../src/ui/icons/named.ts';

describe('an icon that a plugin names', () => {
  test('is one of Puffin, or the piece of a puzzle', () => {
    expect(iconNamed('folder')).toBe('folder');
    for (const name of ['', 'no-such-icon', 'constructor', '__proto__', 'toString', 'https://example.com/a.svg', 'data:image/svg+xml,<svg/>', '<img src=x onerror=alert(1)>', 'Folder', 'folder ']) {
      expect(iconNamed(name), name).toBe('extension');
      expect(iconInSlot(name), name).toBe('extension');
    }
    expect(iconInSlot(null)).toBe('extension');
  });

  test('is never one with which Puffin says how something went', () => {
    expect(iconInSlot('folder')).toBe('folder');
    for (const name of ['check', 'check_circle', 'checklist', 'close', 'error', 'front_hand', 'lock_open', 'rule', 'shield']) {
      expect(Object.hasOwn(ICONS.rounded, name), name).toBe(true);
      expect(iconInSlot(name), name).toBe('extension');
    }
  });
});
