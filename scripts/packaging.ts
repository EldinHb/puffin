// What `npm run package` asks of electron-builder, beside what electron-builder.yml says.

export function packaging(given: NodeJS.ProcessEnv): { args: string[]; env: NodeJS.ProcessEnv } {
  const env = { ...given };
  // A secret that a workflow does not have arrives as an empty variable, and electron-builder takes that for a value.
  for (const name of Object.keys(env)) if (/^(CSC|APPLE)_/.test(name) && !env[name]) delete env[name];

  // electron-builder signs nothing for a pull request unless told to, so that code of others does not get a certificate.
  const hasCertificate = !!(env.CSC_LINK || env.CSC_NAME) && (!env.GITHUB_BASE_REF || env.CSC_FOR_PULL_REQUEST === 'true');
  if (hasCertificate) return { args: [], env };

  // Sign ad hoc, without a certificate: a Mac with Apple silicon starts no app without a signature. The hardened
  // runtime would then keep the app from loading its own libraries.
  delete env.CSC_LINK;
  delete env.CSC_NAME;
  delete env.CSC_KEY_PASSWORD;
  env.CSC_FOR_PULL_REQUEST = 'true'; // There is no certificate that code of others could get.
  // Else it takes a certificate of who builds when its name has a "-" in it. An empty keychain has none.
  env.CSC_KEYCHAIN = '/dev/null';
  return { args: ['-c.mac.identity=-', '-c.mac.hardenedRuntime=false'], env };
}
