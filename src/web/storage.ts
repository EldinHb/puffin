/**
 * Whether the browser lets this address keep things. One that blocks it throws at the first look, and a full one at the first write.
 * Puffin is paired and remembers with this, so it says so instead of going on.
 */
export function storageAllows(what: 'reading' | 'writing'): boolean {
  try {
    for (const storage of [localStorage, sessionStorage]) {
      storage.getItem('puffin-probe');
      if (what === 'reading') continue;
      storage.setItem('puffin-probe', 'x'.repeat(200)); // About as much as pairing keeps.
      storage.removeItem('puffin-probe');
    }
    return true;
  } catch {
    return false;
  }
}
