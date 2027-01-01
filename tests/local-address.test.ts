import { expect, test } from 'vitest';
import { isOnMac, localServer } from '../src/ui/remote/local-address.ts';

test('which addresses are a server on localhost of the Mac', () => {
  for (const host of ['localhost', '127.0.0.1', '0.0.0.0', '[::1]', '[::]']) expect(localServer(`http://${host}:3000/a?b=1#c`), host).toEqual({ port: 3000, path: '/a?b=1#c' });
  expect(localServer('http://localhost')).toEqual({ port: 80, path: '/' });
  for (const other of ['https://localhost:3000/', 'http://example.com/', 'http://localhost.example.com/', 'http://10.0.0.0:3000/', 'http://127.0.0.1.example.com/', 'localhost', '']) expect(localServer(other), other).toBeNull();
});

test('a name of its own under localhost is only on the Mac too, and another site is not', () => {
  expect(['shop.localhost', '0.0.0.0'].map(isOnMac)).toEqual([true, true]);
  expect(['example.com', 'notlocalhost', 'localhost.example.com'].map(isOnMac)).toEqual([false, false, false]);
});
