import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import { packaging } from '../scripts/packaging.ts';

const adHoc = ['-c.mac.identity=-', '-c.mac.hardenedRuntime=false'];

test('without a certificate a Mac signs ad hoc, also for a pull request', () => {
  for (const given of [{}, { GITHUB_BASE_REF: 'main' }]) {
    const { args, env } = packaging(given);
    expect(args).toEqual(adHoc);
    expect(env).toMatchObject({ CSC_FOR_PULL_REQUEST: 'true', CSC_KEYCHAIN: '/dev/null' });
  }
});

test('a secret that a workflow does not have is no certificate', () => {
  const { args, env } = packaging({ CSC_LINK: '', CSC_KEY_PASSWORD: '', APPLE_API_KEY: '', PATH: '/bin', EMPTY: '' });
  expect(args).toEqual(adHoc);
  expect(env).toEqual({ PATH: '/bin', EMPTY: '', CSC_FOR_PULL_REQUEST: 'true', CSC_KEYCHAIN: '/dev/null' });
});

test('with a certificate electron-builder signs as it does by itself', () => {
  for (const given of [{ CSC_LINK: 'file.p12', CSC_KEY_PASSWORD: 'secret' }, { CSC_NAME: 'Puffin' }, { CSC_LINK: 'file.p12', GITHUB_BASE_REF: 'main', CSC_FOR_PULL_REQUEST: 'true' }]) {
    expect(packaging(given)).toEqual({ args: [], env: given });
  }
});

test('a pull request does not get the certificate unless that is asked for', () => {
  const { args, env } = packaging({ CSC_LINK: 'file.p12', CSC_KEY_PASSWORD: 'secret', GITHUB_BASE_REF: 'main' });
  expect(args).toEqual(adHoc);
  expect(env).toEqual({ GITHUB_BASE_REF: 'main', CSC_FOR_PULL_REQUEST: 'true', CSC_KEYCHAIN: '/dev/null' });
});

test('the list of files begins with out, or the whole repository goes into the app', () => {
  const lists = [...readFileSync('electron-builder.yml', 'utf8').matchAll(/^ *files:\n *(.*)$/gm)].map(([, first]) => first);
  expect(lists).toEqual(['- out/**']);
});
