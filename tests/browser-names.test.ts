import { expect, test } from 'vitest';
import { shownHost } from '../src/app/browser/addresses.ts';
import { lookupRule } from '../src/app/browser/names.ts';

const NONE = 'MAP * ~NOTFOUND , EXCLUDE localhost , EXCLUDE 127.0.0.1';
const script = (address: string, isOn = 1) => `<dictionary> {\n  ProxyAutoConfigEnable : ${isOn}\n  ProxyAutoConfigURLString : ${address}\n}`;

test('Chromium looks up no name, but that of the place of a proxy script in use', () => {
  expect(lookupRule('')).toBe(NONE);
  expect(lookupRule(script('http://proxy.firm.example:8080/x.pac'))).toBe(`${NONE} , EXCLUDE proxy.firm.example`);
  expect(lookupRule(script('http://proxy.firm.example/x.pac', 0))).toBe(NONE);
  expect(lookupRule(script('file:///x.pac'))).toBe(NONE);
  expect(lookupRule(script('http://*,MAP/x.pac'))).toBe(NONE);
});

test('of a long host the end is shown, and no part of it is cut in half', () => {
  expect(shownHost(new URL('https://sam:secret@accounts.example.com:8443/x'))).toBe('accounts.example.com:8443');
  expect(shownHost(new URL(`https://accounts.bank.com.${'a'.repeat(50)}.evil.example.co.uk/`))).toBe('….evil.example.co.uk');
  // Cut in half it could read “bank.com”.
  const whole = `${'x'.repeat(55)}bank.example.com`;
  expect(shownHost(new URL(`https://www.${whole}/`))).toBe(`….${whole}`);
});
