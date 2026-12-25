import { expect, test } from 'vitest';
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
